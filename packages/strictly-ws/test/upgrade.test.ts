import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { UpgradeGate, originMatches } from "../dist/esm/index.js";
import type { UpgradeRequest } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

const request = (overrides: Partial<UpgradeRequest> = {}): UpgradeRequest => ({
  origin: "https://game.example.com",
  headers: {},
  ip: "203.0.113.7",
  ...overrides,
});

describe("originMatches", () => {
  it("matches exact origins, hosts and wildcard suffixes", () => {
    assert.equal(originMatches("https://game.example.com", "https://game.example.com"), true);
    assert.equal(originMatches("game.example.com", "https://game.example.com"), true);
    assert.equal(originMatches("*.example.com", "https://a.example.com"), true);
    assert.equal(originMatches("https://*.example.com", "https://a.b.example.com"), true);
    assert.equal(originMatches("*", "https://anything.test"), true);
  });

  it("rejects mismatches and lookalike suffixes", () => {
    assert.equal(originMatches("https://game.example.com", "https://evil.test"), false);
    assert.equal(originMatches("*.example.com", "https://notexample.com"), false);
    assert.equal(originMatches("game.example.com", ""), false);
  });
});

describe("UpgradeGate", () => {
  it("accepts an allowed origin and reserves/releases a slot", async () => {
    const gate = new UpgradeGate({ allowedOrigins: ["https://game.example.com"] });
    const result = await gate.accept(request());
    assert.equal(result.ok, true);
    if (!result.ok) return;
    assert.equal(gate.connectionCount, 1);
    assert.equal(gate.connectionsFor("203.0.113.7"), 1);
    result.release();
    result.release(); // idempotent
    assert.equal(gate.connectionCount, 0);
    assert.equal(gate.connectionsFor("203.0.113.7"), 0);
  });

  it("rejects a disallowed origin with 403", async () => {
    const gate = new UpgradeGate({ allowedOrigins: ["https://game.example.com"] });
    const result = await gate.accept(request({ origin: "https://evil.test" }));
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 403);
      assert.equal(result.code, "origin_not_allowed");
    }
  });

  it("requires an Origin when an allowlist is configured", async () => {
    const gate = new UpgradeGate({ allowedOrigins: ["https://game.example.com"] });
    const result = await gate.accept(request({ origin: undefined }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "origin_required");
  });

  it("lets denials win over allows", async () => {
    const gate = new UpgradeGate({
      allowedOrigins: ["*.example.com"],
      deniedOrigins: ["https://bad.example.com"],
    });
    const result = await gate.accept(request({ origin: "https://bad.example.com" }));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "origin_denied");
  });

  it("rejects oversized or numerous headers with 400", async () => {
    const gate = new UpgradeGate({ maxHeaderCount: 3, maxHeaderBytes: 32 });
    const tooMany = await gate.accept(
      request({ headers: { a: "1", b: "2", c: "3", d: "4" } }),
    );
    assert.equal(tooMany.ok, false);
    if (!tooMany.ok) assert.equal(tooMany.code, "too_many_headers");

    const tooLarge = await gate.accept(request({ headers: { a: "x".repeat(64) } }));
    assert.equal(tooLarge.ok, false);
    if (!tooLarge.ok) assert.equal(tooLarge.code, "headers_too_large");
  });

  it("rate-limits connection attempts per IP", async () => {
    const clock = new FakeClock();
    const gate = new UpgradeGate({
      now: clock.now,
      connectRate: { capacity: 2, refillPerSecond: 0 },
    });

    assert.equal((await gate.accept(request())).ok, true);
    assert.equal((await gate.accept(request())).ok, true);
    const limited = await gate.accept(request());
    assert.equal(limited.ok, false);
    if (!limited.ok) {
      assert.equal(limited.status, 429);
      assert.equal(limited.code, "connect_rate_limited");
    }
  });

  it("enforces the per-IP connection cap and releases on close", async () => {
    const gate = new UpgradeGate({ maxConnectionsPerIp: 2, connectRate: { capacity: 10, refillPerSecond: 10 } });
    const first = await gate.accept(request());
    const second = await gate.accept(request());
    const third = await gate.accept(request());
    assert.equal(first.ok, true);
    assert.equal(second.ok, true);
    assert.equal(third.ok, false);
    if (!third.ok) assert.equal(third.code, "ip_connection_limit");

    if (first.ok) first.release();
    const retry = await gate.accept(request());
    assert.equal(retry.ok, true);
  });

  it("enforces the global connection cap", async () => {
    const gate = new UpgradeGate({
      maxConnectionsTotal: 1,
      maxConnectionsPerIp: 10,
      connectRate: { capacity: 10, refillPerSecond: 10 },
    });
    const first = await gate.accept(request());
    const second = await gate.accept(request({ ip: "198.51.100.1" }));
    assert.equal(first.ok, true);
    assert.equal(second.ok, false);
    if (!second.ok) assert.equal(second.code, "server_full");
  });

  it("runs the authorize hook and propagates identity", async () => {
    const gate = new UpgradeGate({
      authorize: (req) =>
        req.headers["authorization"] === "Bearer good"
          ? { ok: true, principal: { id: "player-1", claims: { role: "admin" } } }
          : { ok: false, reason: "invalid token" },
    });

    const accepted = await gate.accept(
      request({ headers: { authorization: "Bearer good" } }),
    );
    assert.equal(accepted.ok, true);
    if (accepted.ok) {
      assert.equal(accepted.principal.id, "player-1");
      assert.equal(accepted.principal.claims?.["role"], "admin");
    }

    const rejected = await gate.accept(request({ headers: { authorization: "Bearer bad" } }));
    assert.equal(rejected.ok, false);
    if (!rejected.ok) assert.equal(rejected.code, "unauthorized");
  });

  it("contains authorizer exceptions as a 500 rejection", async () => {
    const gate = new UpgradeGate({
      authorize: () => {
        throw new Error("database down");
      },
    });
    const result = await gate.accept(request());
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.status, 500);
      assert.equal(result.code, "authorize_error");
    }
  });

  it("negotiates a subprotocol from the allowlist", async () => {
    const gate = new UpgradeGate({ subprotocols: ["strictly.v1", "strictly.v0"] });
    const result = await gate.accept(
      request({ headers: { "sec-websocket-protocol": "other, strictly.v0" } }),
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.subprotocol, "strictly.v0");
  });

  it("does not count rejected attempts against the connection cap", async () => {
    const gate = new UpgradeGate({ allowedOrigins: ["https://game.example.com"] });
    await gate.accept(request({ origin: "https://evil.test" }));
    assert.equal(gate.connectionCount, 0);
    const accepted = await gate.accept(request());
    assert.equal(accepted.ok, true);
  });

  it("forgets peer state when the last connection closes", async () => {
    const gate = new UpgradeGate({ connectRate: { capacity: 10, refillPerSecond: 10 } });
    const accepted = await gate.accept(request());
    assert.equal(gate.peerCount, 1);
    if (accepted.ok) accepted.release();
    assert.equal(gate.peerCount, 0);
  });
});
