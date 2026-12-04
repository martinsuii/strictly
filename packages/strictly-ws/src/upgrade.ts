/**
 * Upgrade gate: everything that must be true *before* a socket exists.
 *
 * Ordering is deliberate — the cheapest, most attack-resistant checks run first:
 *
 * 1. header count/size caps (bounded memory before anything else),
 * 2. Origin allow/deny list,
 * 3. subprotocol negotiation,
 * 4. per-IP connect-rate token bucket,
 * 5. host `authorize()` hook (token/session validation),
 * 6. global and per-IP connection caps (reserve a slot).
 *
 * A successful `accept()` reserves a slot; the caller **must** call `release()`
 * when the socket closes, otherwise the caps will eventually refuse everyone.
 *
 * @packageDocumentation
 */

import type { BucketConfig } from "@martinsuii/strictly";
import { TokenBucket } from "@martinsuii/strictly";

/** HTTP upgrade request, normalised across Node HTTP and framework shims. */
export interface UpgradeRequest {
  /** `Origin` header, if the client sent one. */
  readonly origin?: string | undefined;
  /** Request URL (may include a query string). */
  readonly url?: string | undefined;
  /** Header bag; keys are matched case-insensitively. */
  readonly headers: Readonly<Record<string, string | string[] | undefined>>;
  /** Remote address, when known. */
  readonly ip?: string | null;
  /** Requested subprotocols, if already parsed by the host. */
  readonly protocol?: string | null;
}

/** Authenticated identity attached to an accepted connection. */
export interface Principal {
  /** Stable identifier (user/account/session). */
  readonly id: string;
  /** Optional host-defined claims for logging/authorisation downstream. */
  readonly claims?: Readonly<Record<string, string>>;
}

/** Successful authorisation. */
export interface AuthorizeOk {
  readonly ok: true;
  readonly principal: Principal;
}

/** Failed authorisation; `status` defaults to 403. */
export interface AuthorizeErr {
  readonly ok: false;
  readonly status?: number;
  readonly reason: string;
}

/** Result of the host's `authorize` hook. */
export type AuthorizeOutcome = AuthorizeOk | AuthorizeErr;

/** Host authorisation hook. May be async (e.g. a token lookup). */
export type Authorizer = (request: UpgradeRequest) => AuthorizeOutcome | Promise<AuthorizeOutcome>;

/** Configuration for {@link UpgradeGate}. */
export interface UpgradeGateConfig {
  /** Exact origins (`https://game.example.com`) or wildcard hosts (`*.example.com`). */
  readonly allowedOrigins?: readonly string[];
  /** Origins checked before {@link allowedOrigins}; denies always win. */
  readonly deniedOrigins?: readonly string[];
  /**
   * Reject requests without an `Origin` header. Defaults to `true` when an
   * allowlist is configured, `false` otherwise.
   */
  readonly requireOrigin?: boolean;
  /** Maximum simultaneous connections across all peers. @default 10_000 */
  readonly maxConnectionsTotal?: number;
  /** Maximum simultaneous connections per peer IP. @default 16 */
  readonly maxConnectionsPerIp?: number;
  /** Maximum number of headers. @default 64 */
  readonly maxHeaderCount?: number;
  /** Maximum total header bytes (names + values). @default 16 * 1024 */
  readonly maxHeaderBytes?: number;
  /** Per-IP connect rate. @default { capacity: 10, refillPerSecond: 1 } */
  readonly connectRate?: BucketConfig;
  /** Subprotocols the server is willing to accept, in preference order. */
  readonly subprotocols?: readonly string[];
  /** Host authorisation hook; runs last so floods never reach it. */
  readonly authorize?: Authorizer;
  /** Monotonic clock injection for tests. */
  readonly now?: () => number;
}

/** Accepted upgrade. */
export interface UpgradeAccepted {
  readonly ok: true;
  readonly principal: Principal;
  /** Negotiated subprotocol, or `null`. */
  readonly subprotocol: string | null;
  /** Release the reserved connection slot. Idempotent. */
  release(): void;
}

/** Rejected upgrade. `status` maps directly to an HTTP response code. */
export interface UpgradeRejected {
  readonly ok: false;
  readonly status: 400 | 403 | 429 | 500;
  readonly code: string;
  readonly message: string;
  readonly retryAfterMs?: number;
}

/** Result of {@link UpgradeGate.accept}. */
export type UpgradeResult = UpgradeAccepted | UpgradeRejected;

/** Mutable per-IP bookkeeping. */
interface PeerState {
  connections: number;
  readonly bucket: TokenBucket;
  lastSeen: number;
}

/** Default connect rate: a short burst, then one per second. */
const DEFAULT_CONNECT_RATE: BucketConfig = Object.freeze({
  capacity: 10,
  refillPerSecond: 1,
});

/**
 * Pre-upgrade validation with bounded, self-cleaning per-IP state.
 *
 * @example
 * ```ts
 * const gate = new UpgradeGate({
 *   allowedOrigins: ["https://game.example.com"],
 *   authorize: (req) => verifyToken(headerValue(req.headers, "authorization")),
 * });
 *
 * const result = await gate.accept({ headers, origin, ip });
 * if (!result.ok) return response.writeHead(result.status).end(result.message);
 * socket.on("close", result.release);
 * ```
 */
export class UpgradeGate {
  private readonly config: UpgradeGateConfig;
  private readonly now: () => number;
  private readonly peers = new Map<string, PeerState>();
  private totalConnections = 0;
  private readonly requiresOrigin: boolean;
  private readonly allowed: readonly string[];
  private readonly denied: readonly string[];
  private readonly connectRate: BucketConfig;

  constructor(config: UpgradeGateConfig = {}) {
    this.config = config;
    this.now = config.now ?? (() => Date.now());
    this.allowed = config.allowedOrigins ?? [];
    this.denied = config.deniedOrigins ?? [];
    this.requiresOrigin = config.requireOrigin ?? this.allowed.length > 0;
    this.connectRate = config.connectRate ?? DEFAULT_CONNECT_RATE;
  }

  /** Current number of reserved connection slots. */
  get connectionCount(): number {
    return this.totalConnections;
  }

  /** Connections currently reserved for one peer. */
  connectionsFor(ip: string | null | undefined): number {
    if (ip === null || ip === undefined) return 0;
    return this.peers.get(ip)?.connections ?? 0;
  }

  /** Number of tracked peer IPs (bounded by live connections + recent rejects). */
  get peerCount(): number {
    return this.peers.size;
  }

  /**
   * Validate an upgrade request and reserve a connection slot on success.
   *
   * Never throws: authorizer exceptions become a `500` rejection.
   */
  async accept(request: UpgradeRequest): Promise<UpgradeResult> {
    const now = this.now();

    const headerCheck = this.checkHeaders(request.headers);
    if (headerCheck !== null) return headerCheck;

    const origin = request.origin ?? headerValue(request.headers, "origin");
    const originCheck = this.checkOrigin(origin);
    if (originCheck !== null) return originCheck;

    const subprotocol = this.negotiate(request);

    const ip = request.ip ?? null;
    const peer = this.peerFor(ip, now);
    const rate = peer.bucket.consume(1, now);
    if (!rate.ok) {
      return {
        ok: false,
        status: 429,
        code: "connect_rate_limited",
        message: "Too many connection attempts",
        retryAfterMs: rate.retryAfterMs,
      };
    }

    let principal: Principal = { id: "anonymous" };
    if (this.config.authorize !== undefined) {
      let outcome: AuthorizeOutcome;
      try {
        outcome = await this.config.authorize(request);
      } catch {
        return {
          ok: false,
          status: 500,
          code: "authorize_error",
          message: "Authorization hook failed",
        };
      }
      if (!outcome.ok) {
        return {
          ok: false,
          status: (outcome.status ?? 403) as 400 | 403 | 429 | 500,
          code: "unauthorized",
          message: outcome.reason,
        };
      }
      principal = outcome.principal;
    }

    if (this.totalConnections >= (this.config.maxConnectionsTotal ?? 10_000)) {
      return {
        ok: false,
        status: 429,
        code: "server_full",
        message: "Server connection limit reached",
      };
    }
    if (peer.connections >= (this.config.maxConnectionsPerIp ?? 16)) {
      return {
        ok: false,
        status: 429,
        code: "ip_connection_limit",
        message: "Too many connections from this peer",
      };
    }

    peer.connections += 1;
    peer.lastSeen = now;
    this.totalConnections += 1;

    let released = false;
    return {
      ok: true,
      principal,
      subprotocol,
      release: () => {
        if (released) return;
        released = true;
        peer.connections = Math.max(0, peer.connections - 1);
        peer.lastSeen = this.now();
        this.totalConnections = Math.max(0, this.totalConnections - 1);
        this.maybeForgetPeer(ip, peer);
      },
    };
  }

  /** Drop all per-peer state and counters (tests, graceful shutdown). */
  reset(): void {
    this.peers.clear();
    this.totalConnections = 0;
  }

  /** Header count/size caps. */
  private checkHeaders(
    headers: Readonly<Record<string, string | string[] | undefined>>,
  ): UpgradeRejected | null {
    const maxCount = this.config.maxHeaderCount ?? 64;
    const maxBytes = this.config.maxHeaderBytes ?? 16 * 1024;
    let count = 0;
    let bytes = 0;

    for (const key of Object.keys(headers)) {
      count += 1;
      if (count > maxCount) {
        return {
          ok: false,
          status: 400,
          code: "too_many_headers",
          message: `More than ${maxCount} headers`,
        };
      }
      const value = headers[key];
      bytes += key.length;
      if (typeof value === "string") bytes += value.length;
      else if (Array.isArray(value)) {
        for (const item of value) bytes += item.length;
      }
      if (bytes > maxBytes) {
        return {
          ok: false,
          status: 400,
          code: "headers_too_large",
          message: `Headers exceed ${maxBytes} bytes`,
        };
      }
    }
    return null;
  }

  /** Origin allow/deny evaluation. */
  private checkOrigin(origin: string | undefined): UpgradeRejected | null {
    if (origin === undefined || origin === "") {
      if (this.requiresOrigin) {
        return {
          ok: false,
          status: 403,
          code: "origin_required",
          message: "Missing Origin header",
        };
      }
      return null;
    }

    for (const pattern of this.denied) {
      if (originMatches(pattern, origin)) {
        return {
          ok: false,
          status: 403,
          code: "origin_denied",
          message: "Origin is explicitly denied",
        };
      }
    }

    if (this.allowed.length === 0) return null;
    for (const pattern of this.allowed) {
      if (originMatches(pattern, origin)) return null;
    }
    return {
      ok: false,
      status: 403,
      code: "origin_not_allowed",
      message: "Origin is not in the allowlist",
    };
  }

  /** Pick the first requested subprotocol the server supports. */
  private negotiate(request: UpgradeRequest): string | null {
    const supported = this.config.subprotocols;
    if (supported === undefined || supported.length === 0) return null;

    const requested =
      request.protocol ??
      headerValue(request.headers, "sec-websocket-protocol") ??
      "";
    const offered = requested
      .split(",")
      .map((item) => item.trim())
      .filter((item) => item.length > 0);

    for (const protocol of offered) {
      if (supported.includes(protocol)) return protocol;
    }
    return null;
  }

  /** Fetch or create the per-peer record. */
  private peerFor(ip: string | null, now: number): PeerState {
    const key = ip ?? "unknown";
    let peer = this.peers.get(key);
    if (peer === undefined) {
      peer = {
        connections: 0,
        bucket: new TokenBucket(this.connectRate, now),
        lastSeen: now,
      };
      this.peers.set(key, peer);
      this.maybeBoundPeerMap();
    }
    return peer;
  }

  /** Forget idle peers so a spoofed-IP flood cannot grow the map forever. */
  private maybeForgetPeer(ip: string | null, peer: PeerState): void {
    if (ip === null) return;
    if (peer.connections > 0) return;
    this.peers.delete(ip);
  }

  /** Hard cap on tracked peers, preferring to drop idle entries. */
  private maybeBoundPeerMap(): void {
    const limit = 10_000;
    if (this.peers.size <= limit) return;
    for (const [ip, peer] of this.peers) {
      if (peer.connections === 0) {
        this.peers.delete(ip);
        if (this.peers.size <= limit) return;
      }
    }
  }
}

/** Read a possibly multi-valued header as a single string. */
const headerValue = (
  headers: Readonly<Record<string, string | string[] | undefined>>,
  name: string,
): string | undefined => {
  const raw = headers[name] ?? headers[name.toLowerCase()];
  return Array.isArray(raw) ? raw[0] : raw;
};

/** Lowercased host (no scheme, path, or port) for `Origin` values. */
const hostOf = (value: string): string => {
  let host = value.trim().toLowerCase();
  const schemeIndex = host.indexOf("://");
  if (schemeIndex !== -1) host = host.slice(schemeIndex + 3);
  const slash = host.indexOf("/");
  if (slash !== -1) host = host.slice(0, slash);
  const at = host.lastIndexOf("@");
  if (at !== -1) host = host.slice(at + 1);
  const colon = host.lastIndexOf(":");
  if (colon !== -1 && host.indexOf("]") === -1) host = host.slice(0, colon);
  return host;
};

/**
 * Match an origin against an allowlist pattern.
 *
 * Supported forms:
 * - `*` — any origin,
 * - `https://game.example.com` — exact normalised origin,
 * - `game.example.com` — host equality,
 * - `*.example.com` / `https://*.example.com` — host suffix.
 */
export const originMatches = (pattern: string, origin: string): boolean => {
  const trimmed = pattern.trim().toLowerCase();
  if (trimmed === "*") return true;
  if (origin === "") return false;

  const normalizedOrigin = origin.trim().toLowerCase();
  const wildcard = trimmed.indexOf("*.");
  if (wildcard !== -1) {
    const suffix = trimmed.slice(wildcard + 1); // ".example.com"
    return hostOf(normalizedOrigin).endsWith(suffix);
  }

  if (trimmed.includes("://")) return normalizedOrigin === trimmed;
  return hostOf(normalizedOrigin) === trimmed;
};
