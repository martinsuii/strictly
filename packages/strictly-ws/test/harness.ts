/**
 * Shared test helpers for `strictly-ws`.
 *
 * Tests import the built ESM output so the suite exercises the published
 * artifact (run `npm test`, which builds all workspaces first).
 */

import type { WsHandler, WsLike } from "../dist/esm/index.js";

/** In-memory socket implementing {@link WsLike}. */
export class MockSocket implements WsLike {
  bufferedAmount = 0;
  readonly sent: (string | Uint8Array)[] = [];
  readonly closes: { code: number | undefined; reason: string | undefined }[] = [];
  pings = 0;
  terminated = 0;
  private readonly handlers = new Map<string, WsHandler[]>();

  send(data: string | Uint8Array): void {
    this.sent.push(data);
  }

  close(code?: number, reason?: string): void {
    this.closes.push({ code, reason });
  }

  ping(): void {
    this.pings += 1;
  }

  terminate(): void {
    this.terminated += 1;
  }

  on(event: "message" | "close" | "pong" | "error", handler: WsHandler): void {
    const list = this.handlers.get(event) ?? [];
    list.push(handler);
    this.handlers.set(event, list);
  }

  /** Simulate an inbound frame. */
  receive(data: string | Uint8Array): void {
    for (const handler of this.handlers.get("message") ?? []) handler(data);
  }

  /** Simulate a pong control frame. */
  receivePong(): void {
    for (const handler of this.handlers.get("pong") ?? []) handler();
  }

  /** Simulate a transport close. */
  receiveClose(): void {
    for (const handler of this.handlers.get("close") ?? []) handler();
  }

  /** Simulate a transport error. */
  receiveError(error: unknown): void {
    for (const handler of this.handlers.get("error") ?? []) handler(error);
  }
}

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
