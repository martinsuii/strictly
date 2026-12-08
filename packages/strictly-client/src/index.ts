/**
 * `strictly-client` — browser telemetry and friction.
 *
 * ## What client checks can and cannot prove
 *
 * Client code runs on hardware the player controls. Anything here can be
 * inspected, patched, or replayed. Therefore:
 *
 * | Client signal | Can prove | Must be corroborated by (server-side) |
 * | --- | --- | --- |
 * | `visibility.hidden` / `focus.lost` | The tab reported hidden/unfocused | Movement while hidden, physics/rate violations from the same window |
 * | `input.untrusted_event` | An event lacked `isTrusted` | Impossible input rates or physics violations (dispatch is trivial) |
 * | `input.uniform_cadence` | Intervals were low-variance | Server-observed action cadence, rate violations |
 * | `input.impossible_chord` | N keys were reported down | Server-side action legality / cooldowns |
 * | `input.straight_pointer` | Pointer path was straight | Aim/position physics checks |
 * | `frame.stall` / `frame.clock_regression` | Frames stalled or time regressed | Clock ratio checks, server-side sequence gaps |
 * | `tamper.*` | A global looked non-native or devtools seemed open | Nothing on its own — hints only |
 * | `friction.state` | Local friction was applied | Verdict/score history, server-side evidence |
 *
 * Everything the reporter emits is stamped `trust: "untrusted"`. The core engine
 * clamps such evidence below the `kick` threshold by design.
 *
 * @packageDocumentation
 */

export {
  isBrowser,
  resolveEnv,
  on,
  noop,
  monotonicClock,
  createId,
} from "./env.js";
export type {
  ClientEnv,
  ClientEvent,
  ClientListener,
  DocumentLike,
  Listenable,
  ListenerOptions,
  PerformanceLike,
  WindowLike,
} from "./env.js";

export type { Signal, SignalDraft, SignalOptions, SignalSeverity } from "./signals/types.js";
export { emitDraft } from "./signals/types.js";

export { VisibilitySignal } from "./signals/visibility.js";
export type { VisibilityState } from "./signals/visibility.js";

export { InputSignal } from "./signals/input.js";
export type { InputStats, InputSignalOptions } from "./signals/input.js";

export { FrameSignal } from "./signals/frame.js";
export type { FrameStats, FrameSignalOptions } from "./signals/frame.js";

export { TamperSignal } from "./signals/tamper.js";
export type { TamperReport, TamperSignalOptions } from "./signals/tamper.js";

export { TelemetryClient, canonicalFrame, createHmacSigner } from "./reporter.js";
export type {
  TelemetryClientOptions,
  TelemetryFrame,
  TelemetryRecord,
  TelemetrySender,
  TelemetrySigner,
  TelemetryStats,
} from "./reporter.js";

export {
  FrictionController,
  FRICTION_ORDER,
  frictionRank,
} from "./friction.js";
export type { FrictionAction, FrictionConfig, FrictionInfo } from "./friction.js";

export { connect } from "./transport.js";
export { canonicalJson } from "./canonical.js";
export { filterHiddenEntities, isVisibleEntity } from "./filter.js";
export type { HidableEntity } from "./filter.js";

export type {
  Connection,
  ConnectionState,
  ConnectOptions,
  OutboundFrame,
  OutboundSigner,
  ReconnectConfig,
  SocketEvent,
  SocketLike,
} from "./transport.js";
