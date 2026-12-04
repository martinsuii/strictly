/**
 * Heartbeat / liveness monitoring.
 *
 * A ping is sent every `intervalMs`; the connection is considered dead when no
 * pong arrives within `timeoutMs`. RTT samples are smoothed with an EWMA and can
 * be forwarded to the core `ClockGuard` (`engine.heartbeatRtt`) to correct clock
 * offset estimates.
 *
 * Timers are `unref()`'d and always cleared on `stop()`, timeout, or close, so a
 * guard never keeps the process alive.
 *
 * @packageDocumentation
 */

/** Heartbeat timing configuration. */
export interface HeartbeatConfig {
  /** Time between pings. @default 15_000 */
  readonly intervalMs: number;
  /**
   * Maximum time without a pong before the connection is declared dead.
   * Must be comfortably larger than `intervalMs`.
   * @default 45_000
   */
  readonly timeoutMs: number;
}

/** Transport members used by the monitor. */
export interface HeartbeatTarget {
  send?(data: string | Uint8Array): void;
  ping?(): void;
  close?(code?: number, reason?: string): void;
  terminate?(): void;
}

/** Default heartbeat timings. */
export const defaultHeartbeatConfig: HeartbeatConfig = Object.freeze({
  intervalMs: 15_000,
  timeoutMs: 45_000,
});

/** Options for {@link HeartbeatMonitor}. */
export interface HeartbeatOptions {
  readonly config?: Partial<HeartbeatConfig>;
  readonly target: HeartbeatTarget;
  readonly now?: () => number;
  /** Invoked once when the deadline elapses. */
  readonly onTimeout?: (info: HeartbeatTimeoutInfo) => void;
  /** Invoked on every pong with the smoothed RTT. */
  readonly onRtt?: (rttMs: number) => void;
}

/** Details passed to the timeout callback. */
export interface HeartbeatTimeoutInfo {
  /** Last time a pong was observed (or monitor start). */
  readonly lastPongAt: number;
  /** Milliseconds since the last pong. */
  readonly elapsedMs: number;
  /** Number of pings sent since the last pong. */
  readonly missed: number;
}

/** Liveness monitor for one connection. */
export class HeartbeatMonitor {
  private readonly config: HeartbeatConfig;
  private readonly target: HeartbeatTarget;
  private readonly now: () => number;
  private readonly onTimeout: ((info: HeartbeatTimeoutInfo) => void) | undefined;
  private readonly onRtt: ((rttMs: number) => void) | undefined;

  private timer: ReturnType<typeof setInterval> | null = null;
  private lastPongAt = 0;
  private lastPingAt: number | null = null;
  private rttEwma: number | null = null;
  private missed = 0;
  private stopped = true;

  constructor(options: HeartbeatOptions) {
    this.config = { ...defaultHeartbeatConfig, ...options.config };
    this.target = options.target;
    this.now = options.now ?? (() => Date.now());
    this.onTimeout = options.onTimeout;
    this.onRtt = options.onRtt;
  }

  /** `true` while the monitor is scheduled. */
  get running(): boolean {
    return !this.stopped;
  }

  /** Smoothed RTT in milliseconds, or `null` before the first pong. */
  get rttMs(): number | null {
    return this.rttEwma;
  }

  /** Pings sent since the last pong. */
  get missedPings(): number {
    return this.missed;
  }

  /** Start the periodic tick. No-op when already running. */
  start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.lastPongAt = this.now();
    this.missed = 0;
    const interval = Math.max(1, this.config.intervalMs);
    this.timer = setInterval(() => {
      this.tick();
    }, interval);
    this.timer.unref?.();
  }

  /** Record a pong and update the RTT estimate. */
  onPong(): void {
    if (this.stopped) return;
    const at = this.now();
    if (this.lastPingAt !== null) {
      const sample = Math.max(0, at - this.lastPingAt);
      const alpha = 0.2;
      this.rttEwma =
        this.rttEwma === null ? sample : this.rttEwma + alpha * (sample - this.rttEwma);
      this.lastPingAt = null;
      this.onRtt?.(this.rttEwma);
    }
    this.lastPongAt = at;
    this.missed = 0;
  }

  /** Stop the monitor and clear its timer. Idempotent. */
  stop(): void {
    this.stopped = true;
    if (this.timer !== null) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.lastPingAt = null;
  }

  /**
   * Run one liveness check. Public so tests (and hosts with their own tick) can
   * drive the monitor deterministically instead of waiting on timers.
   */
  tick(): void {
    if (this.stopped) return;
    const at = this.now();
    const elapsed = at - this.lastPongAt;

    if (elapsed >= this.config.timeoutMs) {
      this.missed += 1;
      this.onTimeout?.({ lastPongAt: this.lastPongAt, elapsedMs: elapsed, missed: this.missed });
      this.stop();
      return;
    }

    try {
      if (this.target.ping !== undefined) {
        this.target.ping();
        if (this.lastPingAt === null) this.lastPingAt = at;
        this.missed += 1;
      } else if (this.target.send !== undefined) {
        this.target.send('{"type":"ping"}');
      }
    } catch {
      // A transport that throws on ping is as good as dead.
      this.stop();
    }
  }
}
