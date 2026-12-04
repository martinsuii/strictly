/**
 * Primitive building blocks shared by every `strictly` package.
 *
 * Everything here is dependency-free and side-effect-free so it can be imported
 * from Node, browsers, and edge runtimes alike.
 *
 * @packageDocumentation
 */

/**
 * Opaque type helper. Brands a structural type with a compile-time-only tag so
 * that e.g. a plain `string` is not assignable to {@link SessionId}.
 */
declare const brand: unique symbol;

/** A value of type `T` branded with the phantom tag `B`. */
export type Brand<T, B extends string> = T & { readonly [brand]: B };

/** Server-side session identifier. Opaque: construct with {@link asSessionId}. */
export type SessionId = Brand<string, "SessionId">;

/** Authenticated principal (usually a user or account id). */
export type PrincipalId = Brand<string, "PrincipalId">;

/**
 * Logical message stream within a session. A session may carry several
 * independently sequenced streams (movement, chat, telemetry, ...).
 */
export type StreamId = Brand<string, "StreamId">;

/** Integer or fractional millisecond count. Monotonic values are preferred. */
export type Milliseconds = Brand<number, "Milliseconds">;

/** Seconds. */
export type Seconds = Brand<number, "Seconds">;

/** A readonly array with at least one element. */
export type NonEmptyArray<T> = readonly [T, ...T[]];

/** JSON-serialisable value, used for structured event details. */
export type JsonValue =
  | string
  | number
  | boolean
  | null
  | readonly JsonValue[]
  | { readonly [key: string]: JsonValue };

/** A JSON object (the only shape accepted as an event detail bag). */
export type JsonObject = { readonly [key: string]: JsonValue };

// ---------------------------------------------------------------------------
// Brand constructors
// ---------------------------------------------------------------------------

/** Brand a string as a {@link SessionId}. */
export const asSessionId = (value: string): SessionId => value as SessionId;

/** Brand a string as a {@link PrincipalId}. */
export const asPrincipalId = (value: string): PrincipalId => value as PrincipalId;

/** Brand a string as a {@link StreamId}. */
export const asStreamId = (value: string): StreamId => value as StreamId;

/** Brand a number as {@link Milliseconds}. */
export const ms = (value: number): Milliseconds => value as Milliseconds;

/** Brand a number as {@link Seconds}. */
export const sec = (value: number): Seconds => value as Seconds;

/** Convert {@link Seconds} to {@link Milliseconds}. */
export const secondsToMs = (value: Seconds): Milliseconds => ms(value * 1000);

/** Convert {@link Milliseconds} to {@link Seconds}. */
export const msToSeconds = (value: Milliseconds): Seconds => sec(value / 1000);

// ---------------------------------------------------------------------------
// Result type (no exceptions on hot paths)
// ---------------------------------------------------------------------------

/** Machine-readable error codes produced by `strictly` itself. */
export type StrictlyErrorCode =
  | "config_invalid"
  | "unknown_session"
  | "malformed_envelope"
  | "unsupported_version"
  | "internal";

/** A structured, non-throwing error value. */
export interface StrictlyError {
  readonly code: StrictlyErrorCode;
  readonly message: string;
  readonly detail?: JsonObject;
}

/** Successful {@link Result}. */
export interface Ok<T> {
  readonly ok: true;
  readonly value: T;
}

/** Failed {@link Result}. */
export interface Err<E = StrictlyError> {
  readonly ok: false;
  readonly error: E;
}

/** Discriminated union used instead of exceptions where failure is expected. */
export type Result<T, E = StrictlyError> = Ok<T> | Err<E>;

/** Wrap a value in an {@link Ok}. */
export const ok = <T>(value: T): Ok<T> => ({ ok: true, value });

/** Wrap an error in an {@link Err}. */
export const err = <E>(error: E): Err<E> => ({ ok: false, error });

/** Type guard for {@link Ok}. */
export const isOk = <T, E>(result: Result<T, E>): result is Ok<T> => result.ok;

/** Type guard for {@link Err}. */
export const isErr = <T, E>(result: Result<T, E>): result is Err<E> => !result.ok;

/** Return the success value or a fallback when the result is an {@link Err}. */
export const unwrapOr = <T, E>(result: Result<T, E>, fallback: T): T =>
  result.ok ? result.value : fallback;

// ---------------------------------------------------------------------------
// Numeric helpers (allocation-free, NaN-safe)
// ---------------------------------------------------------------------------

/** Clamp `value` into the inclusive range `[min, max]`. */
export const clamp = (value: number, min: number, max: number): number =>
  value < min ? min : value > max ? max : value;

/** `true` when `value` is a finite number. */
export const isFiniteNumber = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

/** Euclidean distance between two `[x, y, z]` triples. */
export const distance3 = (
  ax: number,
  ay: number,
  az: number,
  bx: number,
  by: number,
  bz: number,
): number => {
  const dx = ax - bx;
  const dy = ay - by;
  const dz = az - bz;
  return Math.sqrt(dx * dx + dy * dy + dz * dz);
};
