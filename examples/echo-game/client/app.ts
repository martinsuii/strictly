/**
 * Browser entry point for the echo-game demo.
 *
 * Bundled by `examples/echo-game/build.mjs` (esbuild) into `public/app.js`.
 */

import {
  FrictionController,
  InputSignal,
  TelemetryClient,
  VisibilitySignal,
  connect,
  createHmacSigner,
} from "@martinsuii/strictly-client";
import type { TelemetryFrame } from "@martinsuii/strictly-client";

interface DemoConfig {
  token: string;
  kid: string;
  secret: string;
}

interface ServerFrame {
  type: string;
  accepted?: boolean;
  verdict?: string;
  score?: number;
  reason?: string | null;
  authoritative?: { x: number; y: number } | null;
  code?: string;
  message?: string;
  principal?: string;
}

const logEl = document.getElementById("log");
const statusEl = document.getElementById("status");
const scoreEl = document.getElementById("score");
const verdictEl = document.getElementById("verdict");
const frictionEl = document.getElementById("friction");

const log = (message: string, kind: "info" | "warn" | "error" = "info"): void => {
  if (logEl === null) return;
  const row = document.createElement("div");
  row.className = `row ${kind}`;
  row.textContent = message;
  logEl.prepend(row);
  while (logEl.childElementCount > 200) logEl.lastElementChild?.remove();
};

const main = async (): Promise<void> => {
  const config = (await (await fetch("/config")).json()) as DemoConfig;
  const name = `player-${Math.floor(Math.random() * 900 + 100)}`;

  let cheating = false;
  let hiddenReported = false;

  const friction = new FrictionController({
    maxAction: "challenge",
    stepDownMs: 20_000,
    onApply: (info) => {
      if (frictionEl !== null) frictionEl.textContent = info.action;
      log(`friction → ${info.action} (${info.reason})`, "warn");
    },
  });

  const connection = connect({
    url: `ws://${location.host}/ws?token=${encodeURIComponent(config.token)}&name=${name}`,
    heartbeatIntervalMs: 10_000,
    signer: createHmacSigner(config.secret, config.kid),
    reconnect: { enabled: true, maxAttempts: 3 },
    onOpen: () => {
      if (statusEl !== null) statusEl.textContent = "connected";
      log(`connected as ${name}`);
    },
    onClose: (info) => {
      if (statusEl !== null) statusEl.textContent = info.willReconnect ? "reconnecting" : "closed";
      log(`closed (${info.code}) ${info.reason}`, "error");
    },
    onError: (error) => log(`transport error: ${String(error)}`, "error"),
    onFrame: (raw) => {
      const frame = raw as ServerFrame;
      if (frame.type === "welcome") {
        log(`server session ${String(frame.principal)} ready`);
        return;
      }
      if (frame.type === "guard") {
        log(`guard ${frame.code ?? ""}: ${frame.message ?? ""}`, "warn");
        friction.raise(frame.code ?? "guard.event", "flag");
        return;
      }
      if (frame.type === "verdict") {
        if (scoreEl !== null) scoreEl.textContent = String(frame.score ?? 0);
        if (verdictEl !== null) verdictEl.textContent = String(frame.verdict ?? "allow");
        if (frame.accepted === false) {
          log(`rejected (${frame.reason ?? "unknown"}) verdict=${frame.verdict ?? "?"}`, "error");
          if ((frame.score ?? 0) >= 20) friction.raise("server score", "throttle_input");
          if ((frame.score ?? 0) >= 50) friction.raise("server score", "challenge");
        }
        return;
      }
      if (frame.type === "telemetry-ack") {
        if (scoreEl !== null) scoreEl.textContent = String(frame.score ?? 0);
      }
    },
  });

  const telemetry = new TelemetryClient({
    flushIntervalMs: 1_000,
    signer: createHmacSigner(config.secret, config.kid),
    send: (frame: TelemetryFrame) => {
      connection.send("telemetry", { trust: "untrusted", events: frame.events });
    },
  });
  telemetry.start();

  const visibility = new VisibilitySignal({
    emit: (draft) => {
      telemetry.ingest(draft);
      if (draft.code === "visibility.hidden" && !hiddenReported) {
        hiddenReported = true;
        log("visibility hidden → telemetry hint sent");
      }
    },
  });
  visibility.start();

  const input = new InputSignal({
    emit: (draft) => telemetry.ingest(draft),
  });
  input.start();

  // 10 Hz authoritative movement loop.
  let x = 0;
  window.setInterval(() => {
    const step = cheating ? 3 : 0.1;
    x += step;
    connection.send("move", { x: Number(x.toFixed(3)), y: 0 });
  }, 100);

  document.getElementById("speed")?.addEventListener("click", () => {
    cheating = !cheating;
    log(`speed hack ${cheating ? "enabled (30 u/s)" : "disabled"}`, "warn");
  });

  document.getElementById("flood")?.addEventListener("click", () => {
    log("flooding 60 moves…", "warn");
    for (let i = 0; i < 60; i += 1) connection.send("move", { x: 0, y: 0 });
  });

  document.getElementById("telemetry")?.addEventListener("click", () => {
    telemetry.record("demo.synthetic_event", { trigger: "button" }, "notice");
    telemetry.record("tamper.devtools_hint", { demo: true }, "warn");
    log("sent demo telemetry (untrusted)");
  });

  document.getElementById("reset")?.addEventListener("click", () => {
    friction.reset("manual");
    if (frictionEl !== null) frictionEl.textContent = "none";
    log("friction reset");
  });
};

void main().catch((error: unknown) => {
  log(`startup failed: ${String(error)}`, "error");
});
