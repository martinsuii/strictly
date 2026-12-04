/**
 * Scripted attacker / smoke test.
 *
 * Starts the demo server in-process, runs three attack scenarios, and prints the
 * server's structured event stream. Doubles as an end-to-end integration check:
 *
 *   replay attack      → sequence replay → close 1008
 *   clock speed-up     → clock_speed_anomaly → clock_anomaly rejection
 *   oversized frame    → oversized_frame → close 1009
 *
 * Run with `npm run cheat` (after `npm run build`).
 */

import { randomUUID } from "node:crypto";

import { WebSocket } from "ws";

import { signEnvelope } from "@martinsuii/strictly-ws";
import type { WsGuardEvent } from "@martinsuii/strictly-ws";
import type { StrictlyEvent } from "@martinsuii/strictly";

import { DEMO_KID, DEMO_SECRET, DEMO_TOKEN, startDemoServer } from "./echo-game/server.ts";

const delay = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

const waitClose = (socket: WebSocket, timeoutMs = 3_000): Promise<number> =>
  new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("close timeout")), timeoutMs);
    socket.once("close", (code) => {
      clearTimeout(timer);
      resolve(code);
    });
  });

const frame = (seq: number, ts: number, x: number, y: number): string =>
  JSON.stringify(
    signEnvelope({ v: 1, type: "move", seq, ts, nonce: randomUUID(), x, y }, DEMO_SECRET, DEMO_KID),
  );

const open = async (base: string, name: string): Promise<{ socket: WebSocket; guardEvents: string[] }> => {
  const socket = new WebSocket(`${base}?token=${DEMO_TOKEN}&name=${encodeURIComponent(name)}`);
  const guardEvents: string[] = [];
  socket.on("message", (raw) => {
    try {
      const parsed = JSON.parse(String(raw)) as { type?: string; code?: string; message?: string };
      if (parsed.type === "guard") guardEvents.push(`${parsed.code ?? ""}: ${parsed.message ?? ""}`);
    } catch {
      // Ignore demo framing errors.
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once("open", () => resolve());
    socket.once("error", reject);
  });
  return { socket, guardEvents };
};

const run = async (): Promise<void> => {
  const engineEvents: StrictlyEvent[] = [];
  const server = await startDemoServer({
    port: 0,
    onEvent: (event) => {
      engineEvents.push(event);
      console.log(
        `  [event] ${event.type.padEnd(22)} ${event.severity.padEnd(8)} score=${event.suspicionAfter.toFixed(1)}`,
      );
    },
  });

  console.log(`demo server: ${server.httpUrl}\n`);

  // -------------------------------------------------------------------------
  console.log("scenario 1: replay the same signed frame");
  {
    const { socket, guardEvents } = await open(server.url, "replayer");
    const wire = frame(1, Date.now(), 0.1, 0);
    socket.send(wire);
    await delay(120);
    socket.send(wire);
    const code = await waitClose(socket);
    console.log(`  socket closed with ${code}`);
    for (const event of guardEvents) console.log(`  [guard] ${event}`);
  }

  // -------------------------------------------------------------------------
  console.log("\nscenario 2: client clock running 5x real time");
  {
    const { socket } = await open(server.url, "speedhacker");
    let clientTs = Date.now();
    for (let seq = 1; seq <= 10; seq += 1) {
      clientTs += 500; // 5x the 100ms real interval
      socket.send(frame(seq, clientTs, 0, 0));
      await delay(100);
    }
    await delay(150);
    const anomalies = engineEvents.filter((event) => event.type === "clock_speed_anomaly").length;
    console.log(`  clock_speed_anomaly events: ${anomalies}`);
    socket.close();
    await waitClose(socket).catch(() => 1000);
  }

  // -------------------------------------------------------------------------
  console.log("\nscenario 3: oversized frame");
  {
    const { socket, guardEvents } = await open(server.url, "flooder");
    socket.send("x".repeat(9_000));
    const code = await waitClose(socket);
    console.log(`  socket closed with ${code}`);
    for (const event of guardEvents) console.log(`  [guard] ${event}`);
  }

  await server.close();

  const summary = {
    engineEvents: engineEvents.length,
    byType: engineEvents.reduce<Record<string, number>>((acc, event) => {
      acc[event.type] = (acc[event.type] ?? 0) + 1;
      return acc;
    }, {}),
  };

  console.log("\nserver event summary:");
  console.log(JSON.stringify(summary, null, 2));
  console.log("\nAll scenarios completed.");
};

void run().catch((error: unknown) => {
  console.error("cheat scenario failed:", error);
  process.exitCode = 1;
});

/** Kept for symmetry with the server's event types. */
export type { WsGuardEvent };
