/**
 * Echo-game demo server.
 *
 * A single-file, zero-runtime-dependency reference wiring:
 *
 *   HTTP page → token auth → UpgradeGate → WsGuard (schema + HMAC + replay)
 *     → StrictlyEngine (authoritative physics/clock/rate/suspicion)
 *     → structured events + verdicts back to the browser.
 *
 * Run with `npm run example` (builds the browser bundle first) and open
 * http://localhost:8080.
 *
 * @packageDocumentation
 */

import { createServer } from "node:http";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { WebSocketServer } from "ws";
import type { WebSocket } from "ws";

import { StrictlyEngine } from "@martinsuii/strictly";
import type { PrincipalId, StrictlyEvent } from "@martinsuii/strictly";
import {
  UpgradeGate,
  WsGuard,
  s,
  signedEnvelopeSchema,
} from "@martinsuii/strictly-ws";

import type { Principal, UpgradeRejection } from "@martinsuii/strictly-ws";

/** Demo-only shared secret. Never ship a static key in production. */
export const DEMO_SECRET = "demo-secret-do-not-use";
/** Demo-only bearer token. */
export const DEMO_TOKEN = "dev-token";
/** Demo-only key id. */
export const DEMO_KID = "k1";

const here = dirname(fileURLToPath(import.meta.url));
const publicDir = join(here, "public");

/** Authoritative player state. */
export interface PlayerState {
  x: number;
  y: number;
  z: number;
}

const telemetryEventWithDetail = s.object({
  code: s.string({ maxLength: 64 }),
  severity: s.enum(["info", "notice", "warn"]),
  ts: s.number(),
  trust: s.literal("untrusted"),
  detail: s.any(),
});

const telemetryEventWithoutDetail = s.object({
  code: s.string({ maxLength: 64 }),
  severity: s.enum(["info", "notice", "warn"]),
  ts: s.number(),
  trust: s.literal("untrusted"),
});

/** Wire schema: a move or a telemetry batch, both signed. */
const FrameSchema = s.union([
  signedEnvelopeSchema("move", {
    x: s.number({ min: -1_000, max: 1_000 }),
    y: s.number({ min: -1_000, max: 1_000 }),
  }),
  signedEnvelopeSchema("telemetry", {
    trust: s.literal("untrusted"),
    events: s.array(s.union([telemetryEventWithDetail, telemetryEventWithoutDetail]), {
      minItems: 1,
      maxItems: 32,
    }),
  }),
]);

/** Options for {@link startDemoServer}. */
export interface DemoServerOptions {
  /** TCP port; `0` picks a free one. @default 8080 */
  readonly port?: number;
  /** Called for every engine event (the demo prints/logs these). */
  readonly onEvent?: (event: StrictlyEvent) => void;
}

/** Running demo server handle. */
export interface DemoServer {
  readonly url: string;
  readonly httpUrl: string;
  readonly engine: StrictlyEngine<PlayerState>;
  close(): Promise<void>;
}

/** Authorize a demo connection by query token. */
const authorize = (url: URL): { ok: true; principal: Principal } | { ok: false; reason: string } => {
  const token = url.searchParams.get("token");
  if (token !== DEMO_TOKEN) return { ok: false, reason: "invalid demo token" };
  const name = url.searchParams.get("name")?.slice(0, 24) ?? "player";
  return { ok: true, principal: { id: name, claims: { role: "demo" } } };
};

/** Convert a rejected upgrade into a raw HTTP response. */
const rejectUpgrade = (socket: import("node:stream").Duplex, rejection: UpgradeRejection): void => {
  const body = JSON.stringify({ error: rejection.code, message: rejection.message });
  const head =
    `HTTP/1.1 ${rejection.status} ${rejection.status === 429 ? "Too Many Requests" : "Forbidden"}\r\n` +
    "content-type: application/json\r\n" +
    `content-length: ${Buffer.byteLength(body)}\r\n` +
    "connection: close\r\n\r\n";
  socket.write(head + body);
  socket.destroy();
};

/**
 * Start the demo server.
 *
 * Exported so `examples/headless-cheat.ts` can run attacker scenarios in-process
 * and print the server's event stream.
 */
export const startDemoServer = async (options: DemoServerOptions = {}): Promise<DemoServer> => {
  const engine = new StrictlyEngine<PlayerState>({
    now: () => Date.now(),
    physics: { positionOf: (state) => state },
    config: {
      physics: { maxSpeed: 12, speedTolerance: 1.15, maxSnapDistance: 40 },
      clock: { minSpeedSamples: 3, maxSkewMs: 5_000 },
      suspicion: { decayHalfLifeMs: 20_000 },
    },
  });

  if (options.onEvent !== undefined) engine.on(options.onEvent);

  const gate = new UpgradeGate({
    allowedOrigins: [],
    requireOrigin: false,
    maxConnectionsTotal: 64,
    maxConnectionsPerIp: 8,
    connectRate: { capacity: 20, refillPerSecond: 2 },
    authorize: (request) => {
      const url = new URL(request.url ?? "/", "http://localhost");
      return authorize(url);
    },
  });

  const wss = new WebSocketServer({ noServer: true, maxPayload: 8 * 1024 });

  const httpServer = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname === "/" || url.pathname === "/index.html") {
      try {
        const html = readFileSync(join(publicDir, "index.html"));
        response.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        response.end(html);
      } catch {
        response.writeHead(500, { "content-type": "text/plain" });
        response.end("Run `npm run example:build` first.");
      }
      return;
    }
    if (url.pathname === "/app.js") {
      try {
        const bundle = readFileSync(join(publicDir, "app.js"));
        response.writeHead(200, { "content-type": "text/javascript; charset=utf-8" });
        response.end(bundle);
      } catch {
        response.writeHead(404, { "content-type": "text/plain" });
        response.end("Bundle missing");
      }
      return;
    }
    if (url.pathname === "/config") {
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify({ token: DEMO_TOKEN, kid: DEMO_KID, secret: DEMO_SECRET }));
      return;
    }
    response.writeHead(404, { "content-type": "text/plain" });
    response.end("not found");
  });

  httpServer.on("upgrade", (request, socket, head) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    if (url.pathname !== "/ws") {
      socket.destroy();
      return;
    }

    void gate
      .accept({
        url: request.url,
        origin: request.headers.origin,
        headers: request.headers,
        ip: request.socket.remoteAddress ?? null,
      })
      .then((accepted) => {
        if (!accepted.ok) {
          rejectUpgrade(socket, accepted);
          return;
        }

        wss.handleUpgrade(request, socket, head, (ws) => {
          handleConnection(ws, accepted.principal, accepted.release, engine, options.onEvent);
        });
      });
  });

  const port = options.port ?? 8080;
  await new Promise<void>((resolve, reject) => {
    httpServer.once("error", reject);
    httpServer.listen(port, "127.0.0.1", () => resolve());
  });

  const address = httpServer.address();
  if (address === null || typeof address === "string") throw new Error("no TCP address");
  const httpUrl = `http://127.0.0.1:${address.port}`;

  return {
    url: `ws://127.0.0.1:${address.port}/ws`,
    httpUrl,
    engine,
    close: async () => {
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolve) => wss.close(() => resolve()));
      await new Promise<void>((resolve) => httpServer.close(() => resolve()));
      engine.dispose();
    },
  };
};

/** Attach a guard to one connection and mirror server verdicts to the client. */
const handleConnection = (
  socket: WebSocket,
  principal: Principal,
  release: () => void,
  engine: StrictlyEngine<PlayerState>,
  onEvent: ((event: StrictlyEvent) => void) | undefined,
): void => {
  const sessionId = engine.createSession({
    principalId: principal.id as PrincipalId,
    metadata: { origin: "demo" },
  });

  const guard = new WsGuard<unknown>({
    frame: { schema: FrameSchema, maxBytes: 8 * 1024 },
    auth: { keys: { [DEMO_KID]: DEMO_SECRET }, currentKid: DEMO_KID, maxClockSkewMs: 10_000 },
    heartbeat: { intervalMs: 10_000, timeoutMs: 30_000 },
    onRtt: (rtt) => engine.heartbeatRtt(sessionId, rtt),
    onClose: () => {
      engine.closeSession(sessionId);
      release();
    },
    onEvent: (event) => {
      if (event.type !== "open" && event.type !== "close") {
        socket.send(
          JSON.stringify({
            type: "guard",
            at: event.at,
            severity: event.severity,
            code: event.code,
            message: event.message,
          }),
        );
      }
    },
    onMessage: (value) => {
      const frame = value as {
        type: string;
        seq: number;
        ts: number;
        x?: number;
        y?: number;
        events?: { code: string; severity?: "info" | "notice" | "warn" }[];
      };

      if (frame.type === "telemetry") {
        for (const record of frame.events ?? []) {
          engine.recordSignal(sessionId, {
            code: record.code,
            severity: record.severity ?? "notice",
          });
        }
        socket.send(
          JSON.stringify({
            type: "telemetry-ack",
            score: engine.snapshot(sessionId)?.score ?? 0,
          }),
        );
        return;
      }

      const result = engine.ingest(sessionId, {
        type: "move",
        seq: frame.seq,
        clientTs: frame.ts,
        state: { x: frame.x ?? 0, y: frame.y ?? 0, z: 0 },
      });

      const snapshot = engine.snapshot(sessionId);
      guard.sendJson("state", {
        type: "verdict",
        accepted: result.accepted,
        verdict: result.verdict,
        score: Number(result.score.toFixed(1)),
        reason: result.reason,
        authoritative: snapshot?.state ?? null,
        seq: frame.seq,
      });

      if (result.reason === "rate_limited") {
        socket.send(JSON.stringify({ type: "guard", code: "rate.exceeded", severity: "warn" }));
      }
      if (result.verdict === "kick") {
        guard.close(1008, "kicked");
      }
    },
  });

  guard.attach(socket, principal);
  guard.sendJson("critical", {
    type: "welcome",
    session: sessionId,
    principal: principal.id,
    kid: DEMO_KID,
  });

  if (onEvent !== undefined) {
    socket.on("close", () => {
      // Events are already forwarded through the engine sink.
    });
  }
};

/** Start the server when this file is executed directly. */
const isMain = (): boolean => {
  const entry = process.argv[1];
  if (entry === undefined) return false;
  return import.meta.url === pathToFileURL(entry).href;
};

if (isMain()) {
  const port = Number(process.env["PORT"] ?? 8080);
  const server = await startDemoServer({
    port,
    onEvent: (event) => {
      const detail = JSON.stringify(event.detail);
      console.log(
        `[strictly] ${event.type.padEnd(22)} ${String(event.severity).padEnd(8)} score=${event.suspicionAfter.toFixed(1)} ${detail}`,
      );
    },
  });
  console.log(`\nstrictly demo running at ${server.httpUrl}\n`);
  const shutdown = async (): Promise<void> => {
    await server.close();
    process.exit(0);
  };
  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());
}
