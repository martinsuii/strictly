/**
 * `WsGuard` — the transport-level gatekeeper.
 *
 * Pipeline for every inbound frame:
 *
 * ```
 * bytes → byte cap → UTF-8 → depth/key scan → JSON.parse → schema
 *       → signature/freshness → sequence + nonce replay → host callback
 * ```
 *
 * Failures are emitted as typed {@link WsGuardEvent}s and, for security-grade
 * violations (bad signature, replay), the socket is closed. Outbound frames go
 * through {@link OutboundQueue}; liveness through {@link HeartbeatMonitor}.
 *
 * The guard is transport-agnostic: implement {@link WsLike} or use
 * `strictly-ws/ws` for the `ws` package.
 *
 * @packageDocumentation
 */

import {
  NonceCache,
  SequenceGuard,
  defaultConfig,
  ms,
} from "@martinsuii/strictly";
import type {
  JsonObject,
  Milliseconds,
  SequenceConfig,
  Severity,
} from "@martinsuii/strictly";

import { toWsPayload } from "./adapter.js";
import type { WsLike } from "./adapter.js";
import { EnvelopeAuthenticator } from "./auth.js";
import type { AuthConfig, AuthEnvelope } from "./auth.js";
import { OutboundQueue } from "./backpressure.js";
import type {
  BackpressureConfig,
  BackpressureStats,
  Priority,
  SendOutcome,
} from "./backpressure.js";
import { FrameGuard } from "./frame.js";
import type { FrameErrorCode, FrameGuardConfig } from "./frame.js";
import { HeartbeatMonitor } from "./heartbeat.js";
import type { HeartbeatConfig } from "./heartbeat.js";
import type { Principal } from "./upgrade.js";

/** Guard-level event types. */
export type WsGuardEventType =
  | "open"
  | "close"
  | "frame_rejected"
  | "auth_rejected"
  | "replay"
  | "heartbeat_missed"
  | "backpressure_close"
  | "callback_error"
  | "transport_error";

/** A guard-level (non-application) event. */
export interface WsGuardEvent {
  readonly type: WsGuardEventType;
  readonly code: string;
  readonly severity: Severity;
  readonly at: Milliseconds;
  readonly message: string;
  readonly detail: JsonObject;
}

/** Context handed to the message callback. */
export interface WsMessageContext {
  /** Original frame size in bytes. */
  readonly bytes: number;
  /** Parsed envelope (contains `v`, `seq`, `ts`, `type`, ...). */
  readonly envelope: AuthEnvelope;
  /** Smoothed RTT at the time of the message, or `null`. */
  readonly rttMs: number | null;
  /** Principal from the upgrade handshake, when supplied. */
  readonly principal: Principal | null;
}

/** Options for {@link WsGuard}. */
export interface WsGuardOptions<T = unknown> {
  /** Frame limits and schema. */
  readonly frame?: Partial<FrameGuardConfig>;
  /** Envelope authentication; `null`/omitted disables signature checks. */
  readonly auth?: AuthConfig | null;
  /** Heartbeat timings, or `false` to disable. */
  readonly heartbeat?: Partial<HeartbeatConfig> | false;
  /** Outbound backpressure thresholds. */
  readonly backpressure?: Partial<BackpressureConfig>;
  /** Replay window / nonce cache configuration. */
  readonly sequence?: Partial<SequenceConfig>;
  /** Clock injection (tests). */
  readonly now?: () => number;
  /** Called for every frame that passed the whole pipeline. */
  readonly onMessage?: (value: T, context: WsMessageContext) => void;
  /** Called for every guard event (rejections, open/close, timeouts). */
  readonly onEvent?: (event: WsGuardEvent) => void;
  /** Called with each smoothed RTT sample (wire into `engine.heartbeatRtt`). */
  readonly onRtt?: (rttMs: number) => void;
  /** Called once when the connection closes for any reason. */
  readonly onClose?: () => void;
}

/** Counters exposed by {@link WsGuard.stats}. */
export interface WsGuardStats {
  readonly messages: number;
  readonly bytesIn: number;
  readonly rejected: number;
  readonly replayHits: number;
  readonly lastRttMs: number | null;
  readonly backpressure: BackpressureStats | null;
}

/**
 * Per-connection transport guard.
 *
 * One instance per socket. `attach()` may be called again after a disconnect to
 * reuse the guard for a new socket; sequence/nonce state is reset per attachment
 * because it is scoped to the session, not the guard.
 */
export class WsGuard<T = unknown> {
  private readonly options: WsGuardOptions<T>;
  private readonly frames: FrameGuard<T>;
  private readonly authenticator: EnvelopeAuthenticator | null;
  private readonly sequenceConfig: SequenceConfig;
  private readonly now: () => number;

  private sequence = new SequenceGuard(defaultConfig.sequence);
  private nonces: NonceCache;
  private socket: WsLike | null = null;
  private queue: OutboundQueue | null = null;
  private heartbeat: HeartbeatMonitor | null = null;

  private messages = 0;
  private bytesIn = 0;
  private rejected = 0;
  private replayHits = 0;
  private lastRttMs: number | null = null;
  private principal: Principal | null = null;

  constructor(options: WsGuardOptions<T> = {}) {
    this.options = options;
    this.now = options.now ?? (() => Date.now());
    this.frames = new FrameGuard<T>(options.frame ?? {});
    this.authenticator =
      options.auth === undefined || options.auth === null
        ? null
        : new EnvelopeAuthenticator({ ...options.auth, now: options.auth.now ?? this.now });
    this.sequenceConfig = { ...defaultConfig.sequence, ...options.sequence };
    this.nonces = this.createNonceCache();
    this.sequence = new SequenceGuard(this.sequenceConfig);
  }

  /** Configured inbound byte cap (pass to `ws` as `maxPayload`). */
  get maxBytes(): number {
    return this.frames.maxBytes;
  }

  /** Current counters. */
  get stats(): WsGuardStats {
    return {
      messages: this.messages,
      bytesIn: this.bytesIn,
      rejected: this.rejected,
      replayHits: this.replayHits,
      lastRttMs: this.lastRttMs,
      backpressure: this.queue?.stats ?? null,
    };
  }

  /** `true` while a socket is attached. */
  get attached(): boolean {
    return this.socket !== null;
  }

  /**
   * Bind the guard to a socket.
   *
   * @param socket - Transport adapter.
   * @param principal - Identity resolved during the upgrade handshake.
   * @returns Detach function (idempotent; does not close the socket).
   */
  attach(socket: WsLike, principal: Principal | null = null): () => void {
    this.detachInternal();
    this.principal = principal;
    this.socket = socket;
    this.sequence = new SequenceGuard(this.sequenceConfig);
    this.nonces = this.createNonceCache();

    this.queue = new OutboundQueue(
      this.options.backpressure ?? {},
      {
        send: (data) => {
          socket.send(data);
        },
        close: (code, reason) => {
          this.emit("backpressure_close", "warn", "backpressure.closed", "Outbound buffer overflow", {
            reason: reason ?? "backpressure",
            bytes: socket.bufferedAmount ?? 0,
          });
          if (socket.terminate !== undefined) socket.terminate();
          else socket.close(code, reason);
        },
        get bufferedAmount() {
          return socket.bufferedAmount ?? 0;
        },
      },
      this.now,
    );

    if (this.options.heartbeat !== false) {
      this.heartbeat = new HeartbeatMonitor({
        ...(typeof this.options.heartbeat === "object" ? { config: this.options.heartbeat } : {}),
        target: socket,
        now: this.now,
        onRtt: (rtt) => {
          this.lastRttMs = rtt;
          this.options.onRtt?.(rtt);
        },
        onTimeout: (info) => {
          this.emit("heartbeat_missed", "warn", "heartbeat.timeout", "Heartbeat deadline elapsed", {
            elapsedMs: info.elapsedMs,
            missed: info.missed,
          });
          if (socket.terminate !== undefined) socket.terminate();
          else socket.close(1001, "heartbeat timeout");
        },
      });
      this.heartbeat.start();
    }

    socket.on("message", (data) => {
      this.handleMessage(socket, data);
    });
    socket.on("pong", () => {
      if (this.socket === socket) this.heartbeat?.onPong();
    });
    socket.on("close", () => {
      if (this.socket !== socket) return;
      this.emit("close", "info", "connection.closed", "Connection closed", {});
      this.detachInternal();
      this.options.onClose?.();
    });
    socket.on("error", (error) => {
      if (this.socket !== socket) return;
      this.emit("transport_error", "notice", "connection.error", "Transport error", {
        error: error instanceof Error ? error.message : String(error),
      });
    });

    this.emit("open", "info", "connection.open", "Connection established", {
      principal: principal?.id ?? null,
      authenticated: this.authenticator !== null,
    });

    return () => {
      if (this.socket === socket) this.detachInternal();
    };
  }

  /** Send an outbound frame, honouring backpressure. */
  send(priority: Priority, data: string | Uint8Array): SendOutcome {
    if (this.queue === null) return "closed";
    return this.queue.send(priority, data);
  }

  /** Convenience: JSON-encode and send with the given priority. */
  sendJson(priority: Priority, value: unknown): SendOutcome {
    let text: string;
    try {
      text = JSON.stringify(value);
    } catch {
      return "dropped";
    }
    return this.send(priority, text);
  }

  /** Close the socket through the transport. */
  close(code = 1000, reason = "closed"): void {
    this.socket?.close(code, reason);
  }

  /**
   * Drive liveness and backpressure without waiting for timers.
   *
   * Hosts with their own game tick can call this every tick instead of relying
   * on the internal heartbeat interval.
   */
  tick(): void {
    this.heartbeat?.tick();
    this.queue?.flush();
  }

  /** Stop processing and clear per-connection state (does not close the socket). */
  dispose(): void {
    this.detachInternal(true);
  }

  // -------------------------------------------------------------------------
  // Internals
  // -------------------------------------------------------------------------

  private handleMessage(socket: WsLike, raw: unknown): void {
    if (this.socket !== socket) return;

    const payload = toWsPayload(raw);
    if (payload === null) {
      this.rejectFrame("malformed_frame", "Unsupported frame payload type", 1003, true);
      return;
    }

    const parsed = this.frames.parse(payload);
    if (!parsed.ok) {
      this.rejectFrame(parsed.code, parsed.message, parsed.code === "oversized_frame" ? 1009 : 1008, parsed.code === "oversized_frame", {
        ...(parsed.path !== undefined ? { path: parsed.path } : {}),
        ...(parsed.expected !== undefined ? { expected: parsed.expected } : {}),
      });
      return;
    }

    const envelope = parsed.value as unknown as AuthEnvelope;
    if (this.authenticator !== null) {
      const result = this.authenticator.verify(envelope);
      if (!result.ok) {
        this.rejected += 1;
        this.emit("auth_rejected", "critical", `auth.${result.code}`, result.message, {
          code: result.code,
        });
        this.closeWith(1008, "unauthorized");
        return;
      }
    }

    if (typeof envelope.seq === "number") {
      const stream = typeof envelope.type === "string" ? envelope.type : "default";
      const check = this.sequence.check(stream, envelope.seq);
      if (check.status !== "accept") {
        this.replayHits += 1;
        this.rejected += 1;
        this.emit("replay", "critical", `sequence.${check.status}`, "Replayed or stale sequence", {
          stream,
          seq: check.seq,
          watermark: check.watermark,
        });
        this.closeWith(1008, "replay");
        return;
      }
    }

    if (typeof envelope.nonce === "string") {
      if (this.nonces.claim(envelope.nonce) === "reuse") {
        this.replayHits += 1;
        this.rejected += 1;
        this.emit("replay", "critical", "nonce.reused", "Nonce was already used", {});
        this.closeWith(1008, "replay");
        return;
      }
    }

    this.messages += 1;
    this.bytesIn += parsed.bytes;

    try {
      this.options.onMessage?.(parsed.value, {
        bytes: parsed.bytes,
        envelope,
        rttMs: this.lastRttMs,
        principal: this.principal,
      });
    } catch (error) {
      this.emit("callback_error", "warn", "callback.error", "Message handler threw", {
        error: error instanceof Error ? error.message : String(error),
      });
    }
  }

  /** Emit a frame rejection and optionally close. */
  private rejectFrame(
    code: FrameErrorCode,
    message: string,
    closeCode: number,
    close: boolean,
    detail: JsonObject = {},
  ): void {
    this.rejected += 1;
    const severity: Severity = code === "oversized_frame" ? "critical" : "warn";
    this.emit("frame_rejected", severity, code, message, { ...detail, code });
    if (close) this.closeWith(closeCode, code);
  }

  /** Close through the transport, swallowing races. */
  private closeWith(code: number, reason: string): void {
    try {
      this.socket?.close(code, reason);
    } catch {
      // Already closing.
    }
  }

  /** Build and deliver a guard event. Never throws. */
  private emit(
    type: WsGuardEventType,
    severity: Severity,
    code: string,
    message: string,
    detail: JsonObject,
  ): void {
    const event: WsGuardEvent = {
      type,
      severity,
      code,
      message,
      at: ms(this.now()),
      detail,
    };
    try {
      this.options.onEvent?.(event);
    } catch {
      // Event sinks must not break the transport.
    }
  }

  /** Stop heartbeat/queue and forget the socket. */
  private detachInternal(clearSocket = true): void {
    this.heartbeat?.stop();
    this.heartbeat = null;
    this.queue?.clear();
    this.queue = null;
    if (clearSocket) this.socket = null;
    this.principal = null;
  }

  private createNonceCache(): NonceCache {
    return new NonceCache(
      this.sequenceConfig.nonceCacheSize,
      this.sequenceConfig.nonceTtlMs,
      this.now,
    );
  }
}
