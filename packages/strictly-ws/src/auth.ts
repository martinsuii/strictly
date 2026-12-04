/**
 * Envelope authentication: HMAC-SHA256 with key rotation.
 *
 * A signed envelope is a plain JSON object:
 *
 * ```json
 * { "v": 1, "seq": 42, "ts": 1730000000000, "type": "move", "nonce": "...", "kid": "k2", "sig": "..." }
 * ```
 *
 * The signature covers a canonical serialisation of every field except `sig`,
 * so payload fields cannot be altered without invalidating it. Verification:
 *
 * - `v` must match the supported protocol version,
 * - `kid` selects the key (rotation-safe: old keys verify until removed),
 * - `ts` must be within `maxClockSkewMs` of the server clock,
 * - the HMAC is compared in constant time.
 *
 * Replay protection is *not* provided here: the guard pairs this with the core
 * `SequenceGuard` and `NonceCache`. Signing is deterrence and attribution, not a
 * substitute for server-authoritative validation.
 *
 * @packageDocumentation
 */

import { createHmac, timingSafeEqual } from "node:crypto";

/** Protocol version understood by this implementation. */
export const ENVELOPE_VERSION = 1;

/** Minimum envelope shape required for authentication. */
export interface AuthEnvelope {
  readonly v?: number;
  readonly seq?: number;
  readonly ts?: number;
  readonly type?: string;
  readonly nonce?: string;
  readonly kid?: string;
  readonly sig?: string;
  readonly [key: string]: unknown;
}

/** Authentication failure codes. */
export type AuthFailureCode =
  | "shape"
  | "version"
  | "missing_signature"
  | "unknown_key"
  | "bad_signature"
  | "stale"
  | "future";

/** Result of {@link EnvelopeAuthenticator.verify}. */
export type AuthResult =
  | { readonly ok: true; readonly kid: string }
  | { readonly ok: false; readonly code: AuthFailureCode; readonly message: string };

/** Configuration for {@link EnvelopeAuthenticator}. */
export interface AuthConfig {
  /** Key id → shared secret. Secrets are used as raw UTF-8 bytes. */
  readonly keys: Readonly<Record<string, string | Uint8Array>>;
  /** Preferred key used by {@link signEnvelope} when no `kid` is given. */
  readonly currentKid?: string;
  /** Maximum allowed |envelope.ts − server now|. @default 30_000 */
  readonly maxClockSkewMs?: number;
  /** Supported protocol version. @default 1 */
  readonly version?: number;
  /** Monotonic/wall clock injection for tests. @default Date.now */
  readonly now?: () => number;
}

/**
 * Canonical, deterministic JSON for signing.
 *
 * Object keys are sorted recursively and `undefined` members are dropped, so two
 * serialisers with different key order still produce the same bytes.
 */
export const canonicalize = (value: unknown): string => {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return JSON.stringify(value);
    case "number":
      return Number.isFinite(value) ? JSON.stringify(value) : "null";
    case "boolean":
      return value ? "true" : "false";
    case "object": {
      if (Array.isArray(value)) {
        const parts: string[] = [];
        for (const item of value) {
          parts.push(canonicalize(item === undefined ? null : item));
        }
        return `[${parts.join(",")}]`;
      }
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      const parts: string[] = [];
      for (const key of keys) {
        const item = record[key];
        if (item === undefined) continue;
        parts.push(`${JSON.stringify(key)}:${canonicalize(item)}`);
      }
      return `{${parts.join(",")}}`;
    }
    default:
      return "null";
  }
};

/** HMAC input for an envelope (everything except `sig`), domain-separated. */
const signingInput = (envelope: AuthEnvelope): string => {
  const { sig: _sig, ...rest } = envelope;
  return `strictly-envelope-v1\n${canonicalize(rest)}`;
};

/**
 * Compute a base64url HMAC-SHA256 signature for an envelope.
 *
 * @param envelope - Envelope without `sig` (a present `sig` is ignored).
 * @param secret - Shared secret.
 */
export const computeSignature = (
  envelope: AuthEnvelope,
  secret: string | Uint8Array,
): string =>
  createHmac("sha256", secret)
    .update(signingInput(envelope), "utf8")
    .digest("base64url");

/**
 * Return a signed copy of an envelope.
 *
 * @example
 * ```ts
 * const wire = signEnvelope(
 *   { v: 1, seq: 1, ts: Date.now(), type: "move", nonce: crypto.randomUUID(), x: 0 },
 *   process.env.STRICTLY_KEY!,
 *   "k1",
 * );
 * socket.send(JSON.stringify(wire));
 * ```
 */
export const signEnvelope = <T extends AuthEnvelope>(
  envelope: T,
  secret: string | Uint8Array,
  kid?: string,
): T & { sig: string; kid?: string } => {
  const base: AuthEnvelope = kid === undefined ? { ...envelope } : { ...envelope, kid };
  return { ...base, sig: computeSignature(base, secret) } as T & { sig: string };
};

/** Constant-time comparison of two base64url strings. */
const safeEqual = (left: string, right: string): boolean => {
  const a = Buffer.from(left, "utf8");
  const b = Buffer.from(right, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
};

/** Verifies signed envelopes against a rotating key set. */
export class EnvelopeAuthenticator {
  private readonly keys: Readonly<Record<string, string | Uint8Array>>;
  private readonly currentKid: string | undefined;
  private readonly maxClockSkewMs: number;
  private readonly version: number;
  private readonly now: () => number;

  constructor(config: AuthConfig) {
    const kids = Object.keys(config.keys);
    if (kids.length === 0) {
      throw new TypeError("strictly-ws: auth.keys must contain at least one key");
    }
    this.keys = config.keys;
    this.currentKid = config.currentKid ?? kids[0];
    this.maxClockSkewMs = Math.max(0, config.maxClockSkewMs ?? 30_000);
    this.version = config.version ?? ENVELOPE_VERSION;
    this.now = config.now ?? (() => Date.now());
  }

  /** Key id used by {@link sign} when none is supplied. */
  get preferredKid(): string | undefined {
    return this.currentKid;
  }

  /** Sign an envelope with the preferred (or specified) key. */
  sign<T extends AuthEnvelope>(envelope: T, kid: string = this.currentKid ?? "default"): T & { sig: string; kid: string } {
    const secret = this.keys[kid];
    if (secret === undefined) {
      throw new TypeError(`strictly-ws: unknown signing key '${kid}'`);
    }
    return signEnvelope(envelope, secret, kid) as T & { sig: string; kid: string };
  }

  /**
   * Verify shape, version, freshness and signature.
   *
   * Never throws.
   */
  verify(envelope: AuthEnvelope): AuthResult {
    if (typeof envelope !== "object" || envelope === null) {
      return { ok: false, code: "shape", message: "Envelope must be an object" };
    }
    const { v, ts, sig } = envelope;
    if (v !== this.version) {
      return {
        ok: false,
        code: "version",
        message: `Unsupported envelope version ${String(v)}`,
      };
    }
    if (typeof ts !== "number" || !Number.isFinite(ts)) {
      return { ok: false, code: "shape", message: "Envelope ts must be a finite number" };
    }
    if (typeof sig !== "string" || sig.length === 0) {
      return { ok: false, code: "missing_signature", message: "Envelope is not signed" };
    }

    const skew = ts - this.now();
    if (skew < -this.maxClockSkewMs) {
      return { ok: false, code: "stale", message: "Envelope timestamp is too old" };
    }
    if (skew > this.maxClockSkewMs) {
      return { ok: false, code: "future", message: "Envelope timestamp is in the future" };
    }

    const kid = envelope.kid ?? this.currentKid ?? "default";
    const secret = this.keys[kid];
    if (secret === undefined) {
      return { ok: false, code: "unknown_key", message: `Unknown key id '${kid}'` };
    }

    const expected = computeSignature(envelope, secret);
    if (!safeEqual(expected, sig)) {
      return { ok: false, code: "bad_signature", message: "Signature mismatch" };
    }

    return { ok: true, kid };
  }
}
