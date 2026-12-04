/**
 * Client transport helper.
 *
 * A small, dependency-free wrapper around any WebSocket-like object that adds:
 *
 * - sequenced, nonce-stamped outbound envelopes,
 * - heartbeats,
 * - reconnect with exponential backoff and jitter,
 * - JSON parsing with contained errors.
 *
 * It works with the browser `WebSocket`, `ws` in Node, or a test double via
 * `factory`.
 *
 * @packageDocumentation
 */

import { canonicalJson } from "./canonical.js";
import { createId, monotonicClock, resolveEnv } from "./env.js";
import type { ClientEnv } from "./env.js";

/** Connection state machine. */
export type ConnectionState = "connecting" | "open" | "closed";

/** Structural WebSocket subset (browser `WebSocket` satisfies it). */
export interface SocketLike {
  readonly readyState?: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: string, listener: (event: SocketEvent) => void): void;
}

/** Event shape shared by browser sockets, `ws`, and fakes. */
export interface SocketEvent {
  readonly data?: unknown;
  readonly code?: number;
  readonly reason?: string;
  readonly error?: unknown;
}

/** Reconnect policy. */
export interface ReconnectConfig {
  /** Enable automatic reconnects. @default false */
  readonly enabled?: boolean;
  /** First retry delay. @default 250 */
  readonly baseDelayMs?: number;
  /** Delay ceiling. @default 15_000 */
  readonly maxDelayMs?: number;
  /** Give up after this many consecutive failures (0 = forever). @default 0 */
  readonly maxAttempts?: number;
  /** Random jitter fraction applied to each delay. @default 0.25 */
  readonly jitter?: number;
}

/** Options for {@link connect}. */
export interface ConnectOptions {
  /** WebSocket URL. */
  readonly url: string;
  /** Subprotocols. */
  readonly protocols?: string | string[];
  /** Socket factory; defaults to the global `WebSocket`. */
  readonly factory?: (url: string, protocols?: string | string[]) => SocketLike;
  /** Clock injection (tests). */
  readonly now?: () => number;
  /** Nonce factory (tests). */
  readonly nonce?: () => string;
  /** Optional outbound signer (HMAC); frames are signed before sending. */
  readonly signer?: OutboundSigner | null;
  /** Heartbeat interval in ms; `0` disables it. @default 15_000 */
  readonly heartbeatIntervalMs?: number;
  /** Automatic reconnect policy. */
  readonly reconnect?: ReconnectConfig;
  /** Called when the socket opens (including after a reconnect). */
  readonly onOpen?: () => void;
  /** Called for every parsed inbound frame. */
  readonly onFrame?: (frame: unknown) => void;
  /** Called when the socket closes. */
  readonly onClose?: (info: { code: number; reason: string; willReconnect: boolean }) => void;
  /** Called for transport errors and malformed inbound frames. */
  readonly onError?: (error: unknown) => void;
}

/** Signs an outbound canonical frame body. */
export interface OutboundSigner {
  readonly kid?: string;
  sign(canonical: string): Promise<string> | string;
}

/** Outbound frame shape produced by {@link Connection.send}. */
export interface OutboundFrame {
  readonly v: 1;
  readonly type: string;
  readonly seq: number;
  readonly ts: number;
  readonly nonce: string;
  readonly [key: string]: unknown;
}

/** Public connection handle. */
export interface Connection {
  /** Send a typed frame. Returns the sequence number used. */
  send(type: string, payload?: Readonly<Record<string, unknown>>): number;
  /** Close and stop reconnecting. */
  close(code?: number, reason?: string): void;
  readonly state: ConnectionState;
  /** Last sequence number used. */
  readonly seq: number;
  /** Consecutive reconnect attempts. */
  readonly reconnectAttempts: number;
}

/** Default socket factory using the global `WebSocket` constructor. */
const defaultFactory = (url: string, protocols?: string | string[]): SocketLike => {
  const Ctor = (globalThis as { WebSocket?: new (url: string, protocols?: string | string[]) => SocketLike })
    .WebSocket;
  if (Ctor === undefined) {
    throw new Error("strictly-client: no global WebSocket; pass options.factory");
  }
  return protocols === undefined ? new Ctor(url) : new Ctor(url, protocols);
};

/**
 * Open a managed connection.
 *
 * @example
 * ```ts
 * const connection = connect({
 *   url: "wss://game.example.com/ws",
 *   heartbeatIntervalMs: 15_000,
 *   reconnect: { enabled: true },
 *   onFrame: (frame) => applyServerState(frame),
 * });
 * connection.send("move", { x: 1, y: 0 });
 * ```
 */
export const connect = (options: ConnectOptions): Connection => new ManagedConnection(options);

/** Implementation of {@link Connection}. */
class ManagedConnection implements Connection {
  private readonly options: ConnectOptions;
  private readonly env: ClientEnv;
  private readonly clock: () => number;
  private readonly factory: (url: string, protocols?: string | string[]) => SocketLike;
  /** Serialises signing + sending so frame order is preserved. */
  private signingChain: Promise<void> = Promise.resolve();

  private socket: SocketLike | null = null;
  private currentState: ConnectionState = "closed";
  private sequence = 0;
  private attempts = 0;
  private heartbeat: ReturnType<typeof setInterval> | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private manualClose = false;

  constructor(options: ConnectOptions) {
    this.options = options;
    this.env = resolveEnv({ ...(options.now !== undefined ? { now: options.now } : {}) });
    this.clock = monotonicClock(this.env.now);
    this.factory = options.factory ?? defaultFactory;
    this.open();
  }

  get state(): ConnectionState {
    return this.currentState;
  }

  get seq(): number {
    return this.sequence;
  }

  get reconnectAttempts(): number {
    return this.attempts;
  }

  send(type: string, payload: Readonly<Record<string, unknown>> = {}): number {
    this.sequence += 1;
    const frame: OutboundFrame = {
      ...payload,
      v: 1,
      type,
      seq: this.sequence,
      ts: this.clock(),
      nonce: this.options.nonce?.() ?? createId(this.env),
    };
    const socket = this.socket;
    if (socket === null || this.currentState !== "open") {
      return this.sequence;
    }
    const signer = this.options.signer;
    if (signer === undefined || signer === null) {
      try {
        socket.send(JSON.stringify(frame));
      } catch (error) {
        this.options.onError?.(error);
      }
      return this.sequence;
    }

    // Signing is async; chain it so frame order is preserved.
    this.signingChain = this.signingChain
      .then(async () => {
        const sig = await signer.sign(canonicalJson(frame));
        const signed =
          signer.kid === undefined ? { ...frame, sig } : { ...frame, sig, kid: signer.kid };
        socket.send(JSON.stringify(signed));
      })
      .catch((error: unknown) => {
        this.options.onError?.(error);
      });
    return this.sequence;
  }

  close(code = 1000, reason = "client closed"): void {
    this.manualClose = true;
    this.stopHeartbeat();
    if (this.retryTimer !== null) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
    const socket = this.socket;
    this.socket = null;
    this.currentState = "closed";
    if (socket !== null) {
      try {
        socket.close(code, reason);
      } catch {
        // Ignore close races.
      }
    }
  }

  private open(): void {
    this.currentState = "connecting";
    let socket: SocketLike;
    try {
      socket = this.factory(this.options.url, this.options.protocols);
    } catch (error) {
      this.currentState = "closed";
      this.options.onError?.(error);
      this.scheduleReconnect();
      return;
    }
    this.socket = socket;

    socket.addEventListener("open", () => {
      if (this.socket !== socket) return;
      this.currentState = "open";
      this.attempts = 0;
      this.startHeartbeat();
      this.options.onOpen?.();
    });

    socket.addEventListener("message", (event) => {
      if (this.socket !== socket) return;
      const data = event.data;
      if (typeof data !== "string") return;
      try {
        this.options.onFrame?.(JSON.parse(data));
      } catch (error) {
        this.options.onError?.(error);
      }
    });

    socket.addEventListener("error", (event) => {
      if (this.socket !== socket) return;
      this.options.onError?.(event.error ?? event);
    });

    socket.addEventListener("close", (event) => {
      if (this.socket !== socket) return;
      this.stopHeartbeat();
      this.socket = null;
      this.currentState = "closed";
      const willReconnect = !this.manualClose && this.shouldReconnect();
      this.options.onClose?.({
        code: event.code ?? 1006,
        reason: event.reason ?? "",
        willReconnect,
      });
      if (willReconnect) this.scheduleReconnect();
    });
  }

  private startHeartbeat(): void {
    const interval = this.options.heartbeatIntervalMs ?? 15_000;
    if (interval <= 0 || typeof globalThis.setInterval !== "function") return;
    this.stopHeartbeat();
    this.heartbeat = globalThis.setInterval(() => {
      if (this.currentState === "open") this.send("ping");
    }, interval);
    (this.heartbeat as { unref?: () => void }).unref?.();
  }

  private stopHeartbeat(): void {
    if (this.heartbeat !== null) {
      clearInterval(this.heartbeat);
      this.heartbeat = null;
    }
  }

  private shouldReconnect(): boolean {
    const policy = this.options.reconnect;
    if (policy?.enabled !== true) return false;
    const max = policy.maxAttempts ?? 0;
    return max === 0 || this.attempts < max;
  }

  private scheduleReconnect(): void {
    const policy = this.options.reconnect;
    if (policy?.enabled !== true) return;
    if (!this.shouldReconnect()) return;

    this.attempts += 1;
    const base = policy.baseDelayMs ?? 250;
    const ceiling = policy.maxDelayMs ?? 15_000;
    const jitter = policy.jitter ?? 0.25;
    const exponential = Math.min(ceiling, base * 2 ** (this.attempts - 1));
    const delay = Math.max(0, exponential * (1 - jitter * Math.random()));

    if (this.retryTimer !== null) clearTimeout(this.retryTimer);
    this.retryTimer = globalThis.setTimeout(() => {
      this.retryTimer = null;
      if (!this.manualClose) this.open();
    }, delay);
    (this.retryTimer as { unref?: () => void }).unref?.();
  }
}
