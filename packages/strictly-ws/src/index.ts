/**
 * `strictly-ws` — WebSocket transport guard.
 *
 * Everything here sits *in front of* application code: upgrade validation, byte
 * caps, strict schema validation, HMAC envelope checks, replay windows,
 * heartbeats and outbound backpressure. Use the core engine
 * (`@martinsuii/strictly`) behind it for authoritative validation.
 *
 * @example
 * ```ts
 * import { WsGuard, UpgradeGate } from "@martinsuii/strictly-ws";
 *
 * const gate = new UpgradeGate({ allowedOrigins: ["https://game.example.com"] });
 * const guard = new WsGuard({
 *   frame: { maxBytes: 4096, schema: MoveSchema },
 *   auth: { keys: { k1: process.env.STRICTLY_KEY! }, currentKid: "k1" },
 *   onMessage: (move, context) => engine.ingest(context.principal!.id, move),
 * });
 * ```
 *
 * @packageDocumentation
 */

export { toWsPayload, headerValue } from "./adapter.js";
export type { WsLike, WsEventName, WsHandler, WsPayload, WsPeerInfo } from "./adapter.js";

export {
  UpgradeGate,
  originMatches,
} from "./upgrade.js";
export type {
  UpgradeRequest,
  UpgradeResult,
  UpgradeAccepted,
  UpgradeRejected,
  UpgradeGateConfig,
  Principal,
  Authorizer,
  AuthorizeOutcome,
  AuthorizeOk,
  AuthorizeErr,
} from "./upgrade.js";

export {
  FrameGuard,
  compileSchema,
  defaultFrameConfig,
  s,
  signedEnvelopeSchema,
} from "./frame.js";
export type {
  FrameGuardConfig,
  FrameParseResult,
  FrameErrorCode,
  Schema,
  SchemaOutcome,
  CompiledValidator,
  StringSchema,
  NumberSchema,
  BooleanSchema,
  NullSchema,
  LiteralSchema,
  EnumSchema,
  ArraySchema,
  TupleSchema,
  ObjectSchema,
  AnySchema,
  NullableSchema,
  UnionSchema,
} from "./frame.js";

export {
  EnvelopeAuthenticator,
  canonicalize,
  computeSignature,
  signEnvelope,
  ENVELOPE_VERSION,
} from "./auth.js";
export type {
  AuthConfig,
  AuthEnvelope,
  AuthFailureCode,
  AuthResult,
} from "./auth.js";

export {
  HeartbeatMonitor,
  defaultHeartbeatConfig,
} from "./heartbeat.js";
export type {
  HeartbeatConfig,
  HeartbeatTarget,
  HeartbeatOptions,
  HeartbeatTimeoutInfo,
} from "./heartbeat.js";

export {
  OutboundQueue,
  defaultBackpressureConfig,
} from "./backpressure.js";
export type {
  BackpressureConfig,
  BackpressureTarget,
  BackpressureStats,
  Priority,
  SendOutcome,
} from "./backpressure.js";

export { WsGuard } from "./guard.js";
export type {
  WsGuardOptions,
  WsGuardEvent,
  WsGuardEventType,
  WsGuardStats,
  WsMessageContext,
} from "./guard.js";
