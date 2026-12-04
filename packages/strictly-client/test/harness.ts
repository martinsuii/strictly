/**
 * Fake DOM shim for `strictly-client` tests.
 *
 * Deliberately tiny: the client only depends on a structural subset of
 * `window`/`document`, so no JSDOM is needed.
 */

import type {
  ClientEvent,
  ClientListener,
  DocumentLike,
  ListenerOptions,
  WindowLike,
} from "../dist/esm/index.js";

/** Deterministic clock. */
export class FakeClock {
  private current = 0;
  readonly now = (): number => this.current;
  advance(delta: number): this {
    this.current += delta;
    return this;
  }
  set(value: number): this {
    this.current = value;
    return this;
  }
}

/** Event target that records listeners so tests can dispatch synthetic events. */
export class FakeEmitter {
  private readonly listeners = new Map<string, Set<ClientListener>>();

  addEventListener(type: string, listener: ClientListener, _options?: ListenerOptions | boolean): void {
    const set = this.listeners.get(type) ?? new Set<ClientListener>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  removeEventListener(type: string, listener: ClientListener): void {
    this.listeners.get(type)?.delete(listener);
  }

  /** Number of listeners registered for `type`. */
  listenerCount(type: string): number {
    return this.listeners.get(type)?.size ?? 0;
  }

  /** Dispatch an event to all listeners for its type. */
  emit(type: string, event: Partial<ClientEvent> = {}): void {
    for (const listener of this.listeners.get(type) ?? []) {
      listener({ type, isTrusted: true, ...event });
    }
  }
}

/** Minimal document. */
export class FakeDocument extends FakeEmitter implements DocumentLike {
  hidden = false;
  visibilityState: string = "visible";

  setHidden(hidden: boolean): void {
    this.hidden = hidden;
    this.visibilityState = hidden ? "hidden" : "visible";
    this.emit("visibilitychange");
  }
}

/** Minimal window. */
export class FakeWindow extends FakeEmitter implements WindowLike {
  readonly document: FakeDocument;
  readonly performance: { now(): number };
  innerWidth = 1280;
  innerHeight = 720;
  outerWidth = 1280;
  outerHeight = 720;
  readonly crypto: { randomUUID: () => string };
  private frameCallbacks: ((timestamp: number) => void)[] = [];
  private nextFrameHandle = 1;

  constructor(clock: FakeClock) {
    super();
    this.document = new FakeDocument();
    this.performance = { now: () => clock.now() };
    let counter = 0;
    this.crypto = {
      randomUUID: () => {
        counter += 1;
        return `00000000-0000-4000-8000-${String(counter).padStart(12, "0")}`;
      },
    };
  }

  requestAnimationFrame(callback: (timestamp: number) => void): number {
    const handle = this.nextFrameHandle;
    this.nextFrameHandle += 1;
    this.frameCallbacks.push(callback);
    return handle;
  }

  cancelAnimationFrame(handle: number): void {
    void handle;
    this.frameCallbacks = [];
  }

  /** Run queued frame callbacks with the given timestamp. */
  runFrame(timestamp: number): void {
    const callbacks = this.frameCallbacks.splice(0);
    for (const callback of callbacks) callback(timestamp);
  }
}

/** Build a connected env of fakes. */
export const makeEnv = (): { clock: FakeClock; window: FakeWindow; document: FakeDocument } => {
  const clock = new FakeClock();
  const window = new FakeWindow(clock);
  return { clock, window, document: window.document };
};
