/**
 * SSR-safe environment access.
 *
 * `strictly-client` never touches `window`/`document` at import time and works in
 * Node (tests, SSR) where those globals are absent. All DOM interaction goes
 * through the structural interfaces below, which also makes the signals trivial
 * to test with a fake shim.
 *
 * @packageDocumentation
 */

/** Minimal listener signature: accepts any event-like object. */
export type ClientListener = (event: ClientEvent) => void;

/** Event fields the signals read (all optional, so anything conforms). */
export interface ClientEvent {
  readonly type?: string;
  readonly isTrusted?: boolean;
  readonly detail?: number;
  readonly timeStamp?: number;
  readonly key?: string;
  readonly code?: string;
  readonly clientX?: number;
  readonly clientY?: number;
  readonly target?: unknown;
}

/** `addEventListener` options subset used by the client. */
export interface ListenerOptions {
  readonly passive?: boolean;
  readonly capture?: boolean;
  readonly once?: boolean;
}

/** Anything that can be listened to (window, document, element). */
export interface Listenable {
  addEventListener(type: string, listener: ClientListener, options?: ListenerOptions | boolean): void;
  removeEventListener(type: string, listener: ClientListener, options?: ListenerOptions | boolean): void;
}

/** Document subset. */
export interface DocumentLike extends Listenable {
  readonly visibilityState?: string;
  readonly hidden?: boolean;
  hasFocus?(): boolean;
}

/** Performance subset used for monotonic timing. */
export interface PerformanceLike {
  now(): number;
}

/** Window subset. */
export interface WindowLike extends Listenable {
  readonly document?: DocumentLike;
  readonly performance?: PerformanceLike;
  readonly innerWidth?: number;
  readonly innerHeight?: number;
  readonly outerWidth?: number;
  readonly outerHeight?: number;
  readonly crypto?: { randomUUID?: () => string };
  requestAnimationFrame?(callback: (timestamp: number) => void): number;
  cancelAnimationFrame?(handle: number): void;
}

/** Resolved environment; any member may be `null` in Node/SSR. */
export interface ClientEnv {
  readonly window: WindowLike | null;
  readonly document: DocumentLike | null;
  /** Monotonic milliseconds. Falls back to `Date.now()`. */
  readonly now: () => number;
  /** Schedule a frame callback, or `null` when rAF is unavailable. */
  readonly requestFrame: ((callback: (timestamp: number) => void) => number) | null;
  /** Cancel a frame callback. */
  readonly cancelFrame: ((handle: number) => void) | null;
}

/** `true` when a browser-like `window` is present. */
export const isBrowser = (): boolean =>
  typeof globalThis !== "undefined" &&
  typeof (globalThis as { window?: unknown }).window === "object" &&
  (globalThis as { window?: unknown }).window !== null;

/** Read `globalThis.window` without throwing in SSR. */
const globalWindow = (): WindowLike | null => {
  if (!isBrowser()) return null;
  return (globalThis as unknown as { window: WindowLike }).window;
};

/**
 * Resolve the environment, optionally overriding members (tests pass fakes).
 *
 * Missing capabilities degrade gracefully: signals simply never fire.
 */
export const resolveEnv = (overrides: Partial<ClientEnv> = {}): ClientEnv => {
  const win = overrides.window !== undefined ? overrides.window : globalWindow();
  const doc = overrides.document !== undefined ? overrides.document : (win?.document ?? null);
  const perf = win?.performance;

  const fallbackNow = (): number => {
    if (typeof perf?.now === "function") return perf.now();
    return Date.now();
  };

  return {
    window: win,
    document: doc,
    now: overrides.now ?? fallbackNow,
    requestFrame:
      overrides.requestFrame ??
      (win?.requestAnimationFrame !== undefined
        ? (callback) => win.requestAnimationFrame!(callback)
        : null),
    cancelFrame:
      overrides.cancelFrame ??
      (win?.cancelAnimationFrame !== undefined
        ? (handle) => win.cancelAnimationFrame!(handle)
        : null),
  };
};

/**
 * Add a listener with `passive: true` by default, containing any throw.
 *
 * @returns An idempotent removal function.
 */
export const on = (
  target: Listenable | null | undefined,
  type: string,
  listener: ClientListener,
  options: ListenerOptions = { passive: true },
): (() => void) => {
  if (target === null || target === undefined) return noop;
  try {
    target.addEventListener(type, listener, options);
  } catch {
    return noop;
  }
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    try {
      target.removeEventListener(type, listener, options);
    } catch {
      // Ignore teardown races.
    }
  };
};

/** No-op used for missing capabilities. */
export const noop = (): void => {};

/**
 * Wrap a clock so it never moves backwards.
 *
 * Timestamps are the one thing the client must get right: a regressing clock
 * looks exactly like tampering.
 */
export const monotonicClock = (source: () => number): (() => number) => {
  let last = Number.NEGATIVE_INFINITY;
  return () => {
    const value = source();
    const safe = Number.isFinite(value) ? value : last === Number.NEGATIVE_INFINITY ? 0 : last;
    last = safe > last ? safe : last;
    return last;
  };
};

/**
 * Best-effort unique id: `crypto.randomUUID`, else timestamp + random.
 *
 * This is an identifier, not a security primitive. Never treat it as a secret.
 */
export const createId = (env: ClientEnv): string => {
  const crypto = env.window?.crypto ?? (globalThis as { crypto?: { randomUUID?: () => string } }).crypto;
  if (typeof crypto?.randomUUID === "function") {
    try {
      return crypto.randomUUID();
    } catch {
      // Fall through.
    }
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
};
