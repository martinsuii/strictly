/**
 * Binding for the [`ws`](https://github.com/websockets/ws) package.
 *
 * `ws` is an **optional peer dependency**: core users of `strictly-ws` never need
 * it, and adapters for `uWebSockets.js`/Bun can implement {@link WsLike}
 * directly. This module is only loaded when you import
 * `@martinsuii/strictly-ws/ws`.
 *
 * @packageDocumentation
 */

import type { ServerOptions, WebSocket } from "ws";

import type { WsLike, WsPeerInfo } from "./adapter.js";
import type { WsGuard } from "./guard.js";
import type { Principal } from "./upgrade.js";

/**
 * Adapter options.
 *
 * `ws` does not expose the remote IP or upgrade headers on the socket, so pass
 * them in from the `connection`/`headers` callbacks.
 */
export interface WsBindingOptions {
  /** Peer metadata captured during the upgrade. */
  readonly peer?: WsPeerInfo;
}

/**
 * Wrap a `ws` socket in the transport interface used by {@link WsGuard}.
 *
 * @example
 * ```ts
 * import { WebSocketServer } from "ws";
 * import { WsGuard } from "@martinsuii/strictly-ws";
 * import { toWsLike } from "@martinsuii/strictly-ws/ws";
 *
 * const server = new WebSocketServer({ server, maxPayload: guard.maxBytes });
 * server.on("connection", (socket, request) => {
 *   guard.attach(toWsLike(socket, { ip: request.socket.remoteAddress ?? null }));
 * });
 * ```
 */
export const toWsLike = (socket: WebSocket, options: WsBindingOptions = {}): WsLike => {
  const adapter: WsLike = {
    ...(options.peer !== undefined ? { peer: options.peer } : {}),
    get bufferedAmount() {
      return socket.bufferedAmount;
    },
    send: (data) => {
      socket.send(data);
    },
    close: (code, reason) => {
      socket.close(code, reason);
    },
    ping: () => {
      socket.ping();
    },
    terminate: () => {
      socket.terminate();
    },
    on: (event, handler) => {
      switch (event) {
        case "message":
          socket.on("message", (data) => {
            handler(data);
          });
          break;
        case "close":
          socket.on("close", () => {
            handler();
          });
          break;
        case "pong":
          socket.on("pong", () => {
            handler();
          });
          break;
        case "error":
          socket.on("error", (error) => {
            handler(error);
          });
          break;
      }
    },
  };
  return adapter;
};

/**
 * `WebSocketServer`/`WebSocket` options that mirror the guard's frame cap.
 *
 * Passing this is defence-in-depth: `ws` rejects oversized frames before the
 * guard ever sees them, while the guard still enforces the same cap for other
 * transports.
 */
export const wsServerOptions = (guard: Pick<WsGuard, "maxBytes">): ServerOptions => ({
  maxPayload: guard.maxBytes,
  perMessageDeflate: false,
});

/**
 * Attach a guard to a `ws` socket.
 *
 * @returns Detach function; also call `release()` from the upgrade gate on
 *   `close` if you reserved a connection slot.
 */
export const attachWsGuard = <T>(
  guard: WsGuard<T>,
  socket: WebSocket,
  principal: Principal | null = null,
  options: WsBindingOptions = {},
): (() => void) => guard.attach(toWsLike(socket, options), principal);
