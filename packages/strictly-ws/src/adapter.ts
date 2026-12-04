/**
 * Minimal transport interface.
 *
 * `strictly-ws` is adapter-first: the guard talks to {@link WsLike}, not to the
 * `ws` package. Bind `ws`, `uWebSockets.js`, Bun, or a test double by
 * implementing these six members (see `ws-binding.ts` for a ready-made adapter).
 *
 * @packageDocumentation
 */

/** Events a guard subscribes to. */
export type WsEventName = "message" | "close" | "pong" | "error";

/** Handler shape accepted by {@link WsLike.on}. */
export type WsHandler = (payload?: unknown) => void;

/** Peer metadata captured at upgrade time. */
export interface WsPeerInfo {
  /** Remote address if the transport exposes one. */
  readonly ip: string | null;
  /** Headers captured from the HTTP upgrade request, when available. */
  readonly headers?: Readonly<Record<string, string | undefined>>;
}

/**
 * The only surface `WsGuard` requires from a socket.
 *
 * Every member except `send` and `close` is optional, so minimal adapters (and
 * test doubles) stay small.
 */
export interface WsLike {
  /** Bytes queued but not yet written to the kernel/peer. */
  readonly bufferedAmount?: number;
  /** Peer information, when the adapter can provide it. */
  readonly peer?: WsPeerInfo;
  /** Send one text/binary frame. Must not throw for a normal close race. */
  send(data: string | Uint8Array): void;
  /** Begin the closing handshake. */
  close(code?: number, reason?: string): void;
  /** Send a ping control frame, when the transport supports it. */
  ping?(): void;
  /** Drop the connection without a closing handshake. */
  terminate?(): void;
  /** Subscribe to a transport event. */
  on(event: WsEventName, handler: WsHandler): void;
}

/** Normalised inbound frame payload produced by {@link toWsPayload}. */
export type WsPayload = string | Uint8Array;

/**
 * Convert an arbitrary transport payload into a string or byte array.
 *
 * Handles `Buffer`, `ArrayBuffer`, typed arrays, `Blob`-less browser shims and
 * plain strings. Returns `null` for shapes the guard cannot validate, which the
 * caller must treat as a malformed frame.
 */
export const toWsPayload = (data: unknown): WsPayload | null => {
  if (typeof data === "string") return data;
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (Array.isArray(data) && data.every((part) => part instanceof Uint8Array)) {
    const total = data.reduce((sum: number, part: Uint8Array) => sum + part.byteLength, 0);
    const merged = new Uint8Array(total);
    let offset = 0;
    for (const part of data) {
      merged.set(part, offset);
      offset += part.byteLength;
    }
    return merged;
  }
  return null;
};

/** Read a header value as a single lowercase-keyed string. */
export const headerValue = (
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined => {
  const value = headers[name.toLowerCase()] ?? headers[name];
  return Array.isArray(value) ? value[0] : value;
};
