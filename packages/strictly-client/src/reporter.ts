/**
 * Telemetry reporter.
 *
 * Batches signal drafts into sequenced, optionally signed frames and hands them
 * to a transport callback. Everything it emits is stamped
 * `trust: "untrusted"` — the server must corroborate before acting.
 *
 * Framing contract (compatible with `@martinsuii/strictly-ws` envelopes):
 *
 * ```json
 * {
 *   "v": 1, "type": "telemetry", "seq": 7, "ts": 1730000000000,
 *   "nonce": "…", "trust": "untrusted", "kid": "k1", "sig": "…",
 *   "events": [{ "code": "input.synthetic_click", "severity": "warn", "ts": …, "trust": "untrusted", "detail": {} }]
 * }
 * ```
 *
 * Signing is **deterrence and attribution, not a security boundary**: the key
 * ships to the client, so a determined attacker can extract it. It raises the
 * cost of naive tampering and makes server-side correlation easier.
 *
 * @packageDocumentation
 */

import { canonicalJson } from "./canonical.js";
import { createId, monotonicClock, resolveEnv } from "./env.js";
import type { ClientEnv } from "./env.js";
import type { SignalDraft, SignalSeverity } from "./signals/types.js";

/** One reported observation. */
export interface TelemetryRecord {
  readonly code: string;
  readonly severity: SignalSeverity;
  readonly ts: number;
  /** Always untrusted: enforced by the type and the server. */
  readonly trust: "untrusted";
  readonly detail?: Readonly<Record<string, unknown>>;
}

/** Wire frame emitted by the reporter. */
export interface TelemetryFrame {
  readonly v: 1;
  readonly type: "telemetry";
  readonly seq: number;
  readonly ts: number;
  readonly nonce: string;
  readonly trust: "untrusted";
  readonly events: readonly TelemetryRecord[];
  readonly kid?: string;
  readonly sig?: string;
}

/** Signs the canonical frame body. Implementations may be async. */
export interface TelemetrySigner {
  readonly kid?: string;
  sign(canonical: string): Promise<string> | string;
}

/** Where frames go (a WebSocket send, a fetch call, a queue, ...). */
export type TelemetrySender = (frame: TelemetryFrame) => void;

/** Options for {@link TelemetryClient}. */
export interface TelemetryClientOptions {
  /** Transport callback. Required. */
  readonly send: TelemetrySender;
  /** Monotonic clock override (tests). */
  readonly now?: () => number;
  /** Nonce factory; defaults to `crypto.randomUUID` or a random id. */
  readonly nonce?: () => string;
  /** Batch flush interval. @default 1000 */
  readonly flushIntervalMs?: number;
  /** Maximum queued records before oldest are dropped. @default 128 */
  readonly maxQueue?: number;
  /** Maximum records per frame. @default 16 */
  readonly maxBatch?: number;
  /** Optional signer; when omitted frames are unsigned. */
  readonly signer?: TelemetrySigner | null;
  /** Start the flush timer automatically. @default true */
  readonly autoFlush?: boolean;
}

/** Counters exposed for diagnostics. */
export interface TelemetryStats {
  readonly queued: number;
  readonly dropped: number;
  readonly sent: number;
  readonly frames: number;
  readonly lastTs: number;
  readonly lastSeq: number;
}

/**
 * Batching telemetry client.
 *
 * `record()` is cheap and never throws. `flush()` builds at most one frame per
 * call; `warn`-severity records trigger an immediate asynchronous flush so
 * high-value hints are not delayed by the batching interval.
 */
export class TelemetryClient {
  private readonly env: ClientEnv;
  private readonly options: Required<
    Pick<TelemetryClientOptions, "flushIntervalMs" | "maxQueue" | "maxBatch" | "autoFlush">
  > &
    TelemetryClientOptions;
  private readonly clock: () => number;
  private readonly queue: TelemetryRecord[] = [];

  private seq = 0;
  private lastTs = 0;
  private dropped = 0;
  private sent = 0;
  private frames = 0;
  private timer: ReturnType<typeof setInterval> | null = null;
  private flushing = false;
  private started = false;

  constructor(options: TelemetryClientOptions) {
    this.env = resolveEnv({ ...(options.now !== undefined ? { now: options.now } : {}) });
    this.options = {
      flushIntervalMs: Math.max(50, options.flushIntervalMs ?? 1_000),
      maxQueue: Math.max(1, options.maxQueue ?? 128),
      maxBatch: Math.max(1, options.maxBatch ?? 16),
      autoFlush: options.autoFlush ?? true,
      ...options,
    };
    this.clock = monotonicClock(this.env.now);
  }

  /** Current counters. */
  get stats(): TelemetryStats {
    return {
      queued: this.queue.length,
      dropped: this.dropped,
      sent: this.sent,
      frames: this.frames,
      lastTs: this.lastTs,
      lastSeq: this.seq,
    };
  }

  /** Start the periodic flush timer (no-op without timers). */
  start(): void {
    if (this.started) return;
    this.started = true;
    if (!this.options.autoFlush) return;
    if (typeof globalThis.setInterval !== "function") return;
    this.timer = globalThis.setInterval(() => {
      void this.flush();
    }, this.options.flushIntervalMs);
    (this.timer as { unref?: () => void }).unref?.();
  }

  /** Stop the timer and flush anything queued. */
  async stop(): Promise<void> {
    this.started = false;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    await this.flush();
  }

  /** Record a raw observation. */
  record(code: string, detail?: Readonly<Record<string, unknown>>, severity: SignalSeverity = "info"): void {
    this.push({ code, severity, detail });
  }

  /** Record a signal draft. */
  ingest(draft: SignalDraft): void {
    this.push({ code: draft.code, severity: draft.severity ?? "info", detail: draft.detail });
  }

  /** Queue a record, enforcing the bound and scheduling critical flushes. */
  private push(input: {
    code: string;
    severity: SignalSeverity;
    detail?: Readonly<Record<string, unknown>> | undefined;
  }): void {
    const now = this.clock();
    this.lastTs = Math.max(this.lastTs, now);

    const record: TelemetryRecord =
      input.detail === undefined
        ? { code: input.code, severity: input.severity, ts: this.lastTs, trust: "untrusted" }
        : {
            code: input.code,
            severity: input.severity,
            ts: this.lastTs,
            trust: "untrusted",
            detail: input.detail,
          };

    if (this.queue.length >= this.options.maxQueue) {
      this.queue.shift();
      this.dropped += 1;
    }
    this.queue.push(record);

    if (input.severity === "warn" && this.started) {
      this.scheduleMicrotaskFlush();
    }
  }

  /**
   * Send one batched frame.
   *
   * @returns Number of records sent (0 when the queue was empty).
   */
  async flush(): Promise<number> {
    if (this.flushing || this.queue.length === 0) return 0;
    this.flushing = true;
    try {
      const batch = this.queue.splice(0, this.options.maxBatch);
      this.seq += 1;
      const nonce = this.options.nonce !== undefined ? this.options.nonce() : createId(this.env);

      let frame: TelemetryFrame = {
        v: 1,
        type: "telemetry",
        seq: this.seq,
        ts: this.lastTs,
        nonce,
        trust: "untrusted",
        events: batch,
      };

      if (this.options.signer !== undefined && this.options.signer !== null) {
        try {
          const canonical = canonicalFrame(frame);
          const sig = await this.options.signer.sign(canonical);
          frame = {
            ...frame,
            sig,
            ...(this.options.signer.kid !== undefined ? { kid: this.options.signer.kid } : {}),
          };
        } catch {
          // Signing failures must not drop telemetry; send it unsigned.
        }
      }

      try {
        this.options.send(frame);
        this.sent += batch.length;
        this.frames += 1;
        return batch.length;
      } catch {
        // Transport failure: drop the batch rather than growing the queue.
        this.dropped += batch.length;
        return 0;
      }
    } finally {
      this.flushing = false;
    }
  }

  private scheduleMicrotaskFlush(): void {
    if (typeof queueMicrotask === "function") {
      queueMicrotask(() => {
        void this.flush();
      });
    } else {
      void Promise.resolve().then(() => this.flush());
    }
  }
}

/** Canonical frame body (excludes `sig`) for signing. */
export const canonicalFrame = (frame: TelemetryFrame): string => {
  const { sig: _sig, ...rest } = frame;
  return canonicalJson(rest);
};

/**
 * Create a Web Crypto HMAC-SHA256 signer (browser + Node 20+).
 *
 * The secret is embedded in the client bundle; treat signatures as attribution,
 * never as proof of authenticity.
 */
export const createHmacSigner = (secret: string, kid?: string): TelemetrySigner => {
  const encoder = new TextEncoder();
  type Subtle = NonNullable<typeof globalThis.crypto>["subtle"];
type SigningKey = Awaited<ReturnType<Subtle["importKey"]>>;
  let keyPromise: Promise<SigningKey> | null = null;

  const key = (): Promise<SigningKey> => {
    const subtle = globalThis.crypto?.subtle;
    if (subtle === undefined) {
      return Promise.reject(new Error("Web Crypto is unavailable"));
    }
    keyPromise ??= subtle.importKey(
      "raw",
      encoder.encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    return keyPromise;
  };

  return {
    ...(kid !== undefined ? { kid } : {}),
    async sign(canonical: string): Promise<string> {
      const subtle = globalThis.crypto?.subtle;
      if (subtle === undefined) throw new Error("Web Crypto is unavailable");
      const signature = await subtle.sign("HMAC", await key(), encoder.encode(canonical));
      return base64Url(new Uint8Array(signature));
    },
  };
};

/** Base64url encode without padding. */
const base64Url = (bytes: Uint8Array): string => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  const base64 =
    typeof btoa === "function" ? btoa(binary) : Buffer.from(bytes).toString("base64");
  return base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};
