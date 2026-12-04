import assert from "node:assert/strict";
import { describe, it } from "node:test";

import {
  EnvelopeAuthenticator,
  canonicalize,
  computeSignature,
  signEnvelope,
} from "../dist/esm/index.js";
import type { AuthEnvelope } from "../dist/esm/index.js";

import { FakeClock } from "./harness.ts";

const secret = "test-secret-please-rotate";
const base = (overrides: Partial<AuthEnvelope> = {}): AuthEnvelope => ({
  v: 1,
  seq: 1,
  ts: 1_000,
  type: "move",
  nonce: "nonce-1",
  x: 0,
  ...overrides,
});

describe("canonicalize", () => {
  it("is stable across key order and drops undefined members", () => {
    assert.equal(canonicalize({ a: 1, b: 2 }), canonicalize({ b: 2, a: 1 }));
    assert.equal(canonicalize({ a: 1, b: undefined }), '{"a":1}');
    assert.equal(canonicalize([1, "two", null]), '[1,"two",null]');
  });

  it("renders non-finite numbers as null rather than throwing", () => {
    assert.equal(canonicalize(Number.NaN), "null");
    assert.equal(canonicalize(Number.POSITIVE_INFINITY), "null");
  });

  it("ignores the signature field", () => {
    const envelope = base();
    assert.equal(
      computeSignature({ ...envelope, sig: "abc" }, secret),
      computeSignature(envelope, secret),
    );
  });
});

describe("EnvelopeAuthenticator", () => {
  it("accepts a correctly signed envelope", () => {
    const clock = new FakeClock().set(1_000);
    const auth = new EnvelopeAuthenticator({ keys: { k1: secret }, currentKid: "k1", now: clock.now });
    const signed = signEnvelope(base(), secret, "k1");
    assert.deepEqual(auth.verify(signed), { ok: true, kid: "k1" });
  });

  it("rejects a tampered payload", () => {
    const clock = new FakeClock().set(1_000);
    const auth = new EnvelopeAuthenticator({ keys: { k1: secret }, now: clock.now });
    const signed = signEnvelope(base(), secret, "k1");
    const result = auth.verify({ ...signed, x: 999 });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "bad_signature");
  });

  it("rejects an unsupported version", () => {
    const clock = new FakeClock().set(1_000);
    const auth = new EnvelopeAuthenticator({ keys: { k1: secret }, now: clock.now });
    const result = auth.verify(signEnvelope(base({ v: 2 }), secret, "k1"));
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.code, "version");
  });

  it("rejects stale and future timestamps", () => {
    const clock = new FakeClock().set(100_000);
    const auth = new EnvelopeAuthenticator({
      keys: { k1: secret },
      maxClockSkewMs: 1_000,
      now: clock.now,
    });

    const stale = auth.verify(signEnvelope(base({ ts: 50_000 }), secret, "k1"));
    assert.equal(stale.ok, false);
    if (!stale.ok) assert.equal(stale.code, "stale");

    const future = auth.verify(signEnvelope(base({ ts: 200_000 }), secret, "k1"));
    assert.equal(future.ok, false);
    if (!future.ok) assert.equal(future.code, "future");
  });

  it("rejects unsigned envelopes and unknown keys", () => {
    const clock = new FakeClock().set(1_000);
    const auth = new EnvelopeAuthenticator({ keys: { k1: secret }, now: clock.now });

    const unsigned = auth.verify(base());
    assert.equal(unsigned.ok, false);
    if (!unsigned.ok) assert.equal(unsigned.code, "missing_signature");

    const unknown = auth.verify(signEnvelope(base(), secret, "k9"));
    assert.equal(unknown.ok, false);
    if (!unknown.ok) assert.equal(unknown.code, "unknown_key");
  });

  it("supports key rotation: old keys verify while new keys sign", () => {
    const clock = new FakeClock().set(1_000);
    const auth = new EnvelopeAuthenticator({
      keys: { k1: secret, k2: "next-secret" },
      currentKid: "k2",
      now: clock.now,
    });

    const oldSig = signEnvelope(base(), secret, "k1");
    assert.equal(auth.verify(oldSig).ok, true);

    const rotated = auth.sign(base());
    assert.equal(rotated.kid, "k2");
    assert.equal(auth.verify(rotated).ok, true);
  });

  it("refuses to sign with an unknown key", () => {
    const auth = new EnvelopeAuthenticator({ keys: { k1: secret }, currentKid: "k1" });
    assert.throws(() => auth.sign(base(), "nope"), /unknown signing key/);
  });

  it("requires at least one key at construction", () => {
    assert.throws(() => new EnvelopeAuthenticator({ keys: {} }), /at least one key/);
  });

  it("rejects non-object input without throwing", () => {
    const auth = new EnvelopeAuthenticator({ keys: { k1: secret } });
    assert.equal(auth.verify(null as unknown as AuthEnvelope).ok, false);
    assert.equal(auth.verify("nope" as unknown as AuthEnvelope).ok, false);
  });
});
