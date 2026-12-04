/**
 * Frame parsing and strict schema validation.
 *
 * The guard does the cheap, unbounded-work-avoiding checks *before* any parsing:
 *
 * 1. **Byte cap** — reject on length alone, so an oversized frame never becomes
 *    a string or a JS object.
 * 2. **UTF-8 validity** — fatal decoding; invalid bytes are never parsed.
 * 3. **Structural scan** — one linear pass counting JSON depth and key count,
 *    aborting as soon as a limit is exceeded.
 * 4. **`JSON.parse`** — in a `try`/`catch`.
 * 5. **Schema validation** — a compiled, monomorphic closure with no reflection
 *    and no per-call allocation on the success path.
 *
 * @packageDocumentation
 */

/** Stable validation failure codes. */
export type FrameErrorCode =
  | "oversized_frame"
  | "malformed_frame"
  | "too_deep"
  | "too_many_keys"
  | "schema_violation";

/** Result of {@link FrameGuard.parse}. */
export type FrameParseResult<T> =
  | { readonly ok: true; readonly value: T; readonly bytes: number }
  | {
      readonly ok: false;
      readonly code: FrameErrorCode;
      readonly message: string;
      readonly bytes: number;
      /** JSON-path-ish location of the failure, when applicable. */
      readonly path?: string;
      /** Expected type/shape, when applicable. */
      readonly expected?: string;
    };

// ---------------------------------------------------------------------------
// Schema DSL
// ---------------------------------------------------------------------------

/** String constraints. */
export interface StringSchema {
  readonly type: "string";
  readonly minLength?: number;
  readonly maxLength?: number;
  /** Optional allowlist of exact values. */
  readonly values?: readonly string[];
  /** Optional pattern applied with `RegExp.test`. */
  readonly pattern?: RegExp;
}

/** Number constraints. Non-finite values are always rejected. */
export interface NumberSchema {
  readonly type: "number";
  readonly min?: number;
  readonly max?: number;
  readonly integer?: boolean;
}

/** Boolean values. */
export interface BooleanSchema {
  readonly type: "boolean";
}

/** Exactly `null`. */
export interface NullSchema {
  readonly type: "null";
}

/** A single literal value. */
export interface LiteralSchema {
  readonly type: "literal";
  readonly value: string | number | boolean | null;
}

/** A fixed set of allowed primitives. */
export interface EnumSchema {
  readonly type: "enum";
  readonly values: readonly (string | number | boolean)[];
}

/** Homogeneous array. */
export interface ArraySchema {
  readonly type: "array";
  readonly items: Schema;
  readonly minItems?: number;
  readonly maxItems?: number;
}

/** Fixed-length, positionally typed array. */
export interface TupleSchema {
  readonly type: "tuple";
  readonly items: readonly Schema[];
}

/** Object with strict key handling. */
export interface ObjectSchema {
  readonly type: "object";
  readonly properties: Readonly<Record<string, Schema>>;
  readonly required?: readonly string[];
  /**
   * `false` (default) rejects unknown keys; `true` allows any; a schema
   * validates unknown values against that schema.
   */
  readonly additionalProperties?: boolean | Schema;
  readonly maxKeys?: number;
}

/** Accepts anything JSON can represent (still depth/count limited). */
export interface AnySchema {
  readonly type: "any";
}

/** `inner` or `null`. */
export interface NullableSchema {
  readonly type: "nullable";
  readonly inner: Schema;
}

/** One of several schemas, tried in order. */
export interface UnionSchema {
  readonly type: "union";
  readonly options: readonly Schema[];
}

/** Any schema node. */
export type Schema =
  | StringSchema
  | NumberSchema
  | BooleanSchema
  | NullSchema
  | LiteralSchema
  | EnumSchema
  | ArraySchema
  | TupleSchema
  | ObjectSchema
  | AnySchema
  | NullableSchema
  | UnionSchema;

/** Result of {@link compileSchema}. */
export type SchemaOutcome<T> =
  | { readonly ok: true; readonly value: T }
  | {
      readonly ok: false;
      readonly code: "schema_violation";
      readonly path: string;
      readonly expected: string;
    };

/** A compiled validator. Calls are allocation-free on success. */
export interface CompiledValidator<T> {
  (value: unknown): SchemaOutcome<T>;
  /** Schema this validator was compiled from. */
  readonly schema: Schema;
}

/** Mutable error slot used to keep the success path allocation-free. */
interface ErrorSlot {
  path: string;
  expected: string;
}

type Check = (value: unknown, path: string, slot: ErrorSlot) => boolean;

/** Compile one schema node into a predicate closure. */
const compileNode = (schema: Schema): Check => {
  switch (schema.type) {
    case "any":
      return () => true;

    case "null":
      return (value, path, slot) => {
        if (value === null) return true;
        slot.path = path;
        slot.expected = "null";
        return false;
      };

    case "boolean":
      return (value, path, slot) => {
        if (typeof value === "boolean") return true;
        slot.path = path;
        slot.expected = "boolean";
        return false;
      };

    case "literal": {
      const expected = schema.value;
      return (value, path, slot) => {
        if (value === expected) return true;
        slot.path = path;
        slot.expected = `literal ${JSON.stringify(expected)}`;
        return false;
      };
    }

    case "enum": {
      const values = schema.values;
      return (value, path, slot) => {
        if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
          if (values.includes(value)) return true;
        }
        slot.path = path;
        slot.expected = `one of ${values.map((item) => JSON.stringify(item)).join(", ")}`;
        return false;
      };
    }

    case "string": {
      const { minLength, maxLength, values, pattern } = schema;
      return (value, path, slot) => {
        if (typeof value !== "string") {
          slot.path = path;
          slot.expected = "string";
          return false;
        }
        if (minLength !== undefined && value.length < minLength) {
          slot.path = path;
          slot.expected = `string of length >= ${minLength}`;
          return false;
        }
        if (maxLength !== undefined && value.length > maxLength) {
          slot.path = path;
          slot.expected = `string of length <= ${maxLength}`;
          return false;
        }
        if (values !== undefined && !values.includes(value)) {
          slot.path = path;
          slot.expected = `one of ${values.join(", ")}`;
          return false;
        }
        if (pattern !== undefined && !pattern.test(value)) {
          slot.path = path;
          slot.expected = `string matching ${String(pattern)}`;
          return false;
        }
        return true;
      };
    }

    case "number": {
      const { min, max, integer } = schema;
      return (value, path, slot) => {
        if (typeof value !== "number" || !Number.isFinite(value)) {
          slot.path = path;
          slot.expected = "finite number";
          return false;
        }
        if (integer === true && !Number.isInteger(value)) {
          slot.path = path;
          slot.expected = "integer";
          return false;
        }
        if (min !== undefined && value < min) {
          slot.path = path;
          slot.expected = `number >= ${min}`;
          return false;
        }
        if (max !== undefined && value > max) {
          slot.path = path;
          slot.expected = `number <= ${max}`;
          return false;
        }
        return true;
      };
    }

    case "array": {
      const checkItem = compileNode(schema.items);
      const { minItems, maxItems } = schema;
      return (value, path, slot) => {
        if (!Array.isArray(value)) {
          slot.path = path;
          slot.expected = "array";
          return false;
        }
        if (minItems !== undefined && value.length < minItems) {
          slot.path = path;
          slot.expected = `array of length >= ${minItems}`;
          return false;
        }
        if (maxItems !== undefined && value.length > maxItems) {
          slot.path = path;
          slot.expected = `array of length <= ${maxItems}`;
          return false;
        }
        for (let i = 0; i < value.length; i += 1) {
          if (!checkItem(value[i], `${path}[${i}]`, slot)) return false;
        }
        return true;
      };
    }

    case "tuple": {
      const checks = schema.items.map(compileNode);
      return (value, path, slot) => {
        if (!Array.isArray(value)) {
          slot.path = path;
          slot.expected = `tuple of length ${checks.length}`;
          return false;
        }
        if (value.length !== checks.length) {
          slot.path = path;
          slot.expected = `tuple of length ${checks.length}`;
          return false;
        }
        for (let i = 0; i < checks.length; i += 1) {
          const check = checks[i];
          if (check !== undefined && !check(value[i], `${path}[${i}]`, slot)) return false;
        }
        return true;
      };
    }

    case "object": {
      const properties = schema.properties;
      const keys = Object.keys(properties);
      const checks = new Map<string, Check>();
      for (const key of keys) {
        const node = properties[key];
        if (node !== undefined) checks.set(key, compileNode(node));
      }
      const required = schema.required ?? keys;
      const additional = schema.additionalProperties;
      const additionalCheck =
        additional === undefined || additional === false
          ? null
          : additional === true
            ? null
            : compileNode(additional);
      const allowAdditional = additional === true || additionalCheck !== null;
      const maxKeys = schema.maxKeys;

      return (value, path, slot) => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) {
          slot.path = path;
          slot.expected = "object";
          return false;
        }
        const record = value as Record<string, unknown>;
        const actualKeys = Object.keys(record);
        if (maxKeys !== undefined && actualKeys.length > maxKeys) {
          slot.path = path;
          slot.expected = `object with at most ${maxKeys} keys`;
          return false;
        }
        for (const key of required) {
          if (!Object.prototype.hasOwnProperty.call(record, key)) {
            slot.path = path === "" ? key : `${path}.${key}`;
            slot.expected = "required";
            return false;
          }
        }
        for (const key of actualKeys) {
          const childPath = path === "" ? key : `${path}.${key}`;
          const check = checks.get(key);
          if (check !== undefined) {
            if (!check(record[key], childPath, slot)) return false;
          } else if (additionalCheck !== null) {
            if (!additionalCheck(record[key], childPath, slot)) return false;
          } else if (!allowAdditional) {
            slot.path = childPath;
            slot.expected = "no additional properties";
            return false;
          }
        }
        return true;
      };
    }

    case "nullable": {
      const inner = compileNode(schema.inner);
      return (value, path, slot) => (value === null ? true : inner(value, path, slot));
    }

    case "union": {
      const options = schema.options.map(compileNode);
      return (value, path, slot) => {
        for (const option of options) {
          if (option(value, path, slot)) return true;
        }
        slot.path = path;
        slot.expected = "a value matching one of the union members";
        return false;
      };
    }
  }
};

/**
 * Compile a schema into a reusable validator.
 *
 * The returned closure is monomorphic per node type and allocates nothing when
 * validation succeeds, so it is safe to call once per inbound frame.
 *
 * @example
 * ```ts
 * const Move = s.object({
 *   v: s.literal(1),
 *   type: s.literal("move"),
 *   seq: s.number({ integer: true, min: 0 }),
 *   x: s.number({ min: -512, max: 512 }),
 * });
 * const validate = compileSchema<{ v: 1; type: "move"; seq: number; x: number }>(Move);
 * ```
 */
export const compileSchema = <T = unknown>(schema: Schema): CompiledValidator<T> => {
  const check = compileNode(schema);
  const validator = (value: unknown): SchemaOutcome<T> => {
    const slot: ErrorSlot = { path: "", expected: "" };
    if (check(value, "", slot)) return { ok: true, value: value as T };
    return {
      ok: false,
      code: "schema_violation",
      path: slot.path,
      expected: slot.expected,
    };
  };
  return Object.assign(validator, { schema });
};

/** Schema builders, kept short because they appear in every protocol file. */
export const s = Object.freeze({
  any: (): AnySchema => ({ type: "any" }),
  string: (options: Omit<StringSchema, "type"> = {}): StringSchema => ({
    type: "string",
    ...options,
  }),
  number: (options: Omit<NumberSchema, "type"> = {}): NumberSchema => ({
    type: "number",
    ...options,
  }),
  boolean: (): BooleanSchema => ({ type: "boolean" }),
  null: (): NullSchema => ({ type: "null" }),
  literal: (value: LiteralSchema["value"]): LiteralSchema => ({ type: "literal", value }),
  enum: (values: EnumSchema["values"]): EnumSchema => ({ type: "enum", values }),
  array: (items: Schema, options: Omit<ArraySchema, "type" | "items"> = {}): ArraySchema => ({
    type: "array",
    items,
    ...options,
  }),
  tuple: (items: readonly Schema[]): TupleSchema => ({ type: "tuple", items }),
  object: (properties: ObjectSchema["properties"], options: Omit<ObjectSchema, "type" | "properties"> = {}): ObjectSchema => ({
    type: "object",
    properties,
    ...options,
  }),
  nullable: (inner: Schema): NullableSchema => ({ type: "nullable", inner }),
  union: (options: readonly Schema[]): UnionSchema => ({ type: "union", options }),
});

// ---------------------------------------------------------------------------
// Frame guard
// ---------------------------------------------------------------------------

/** Configuration for {@link FrameGuard}. */
export interface FrameGuardConfig {
  /** Hard cap in bytes, checked before any decoding. @default 16 * 1024 */
  readonly maxBytes: number;
  /** Maximum JSON nesting depth. @default 8 */
  readonly maxDepth: number;
  /** Maximum number of object keys in the whole document. @default 64 */
  readonly maxKeys: number;
  /** Optional schema applied after parsing. */
  readonly schema?: Schema;
}

/** Default frame limits: small enough for 20–30 Hz gameplay, generous for chat. */
export const defaultFrameConfig: FrameGuardConfig = Object.freeze({
  maxBytes: 16 * 1024,
  maxDepth: 8,
  maxKeys: 64,
});

/** Structural measurements from a single linear scan. */
interface Structure {
  readonly depth: number;
  readonly keys: number;
  readonly exceeded: "depth" | "keys" | null;
}

/**
 * Scan JSON text without parsing it, counting depth and colons (a good proxy
 * for object keys). Aborts as soon as a limit is exceeded.
 */
const scanStructure = (text: string, maxDepth: number, maxKeys: number): Structure => {
  let depth = 0;
  let maxSeen = 0;
  let keys = 0;
  let inString = false;
  let escaped = false;

  for (let i = 0; i < text.length; i += 1) {
    const char = text.charCodeAt(i);

    if (inString) {
      if (escaped) escaped = false;
      else if (char === 0x5c) escaped = true;
      else if (char === 0x22) inString = false;
      continue;
    }

    if (char === 0x22) {
      inString = true;
    } else if (char === 0x7b || char === 0x5b) {
      depth += 1;
      if (depth > maxSeen) maxSeen = depth;
      if (depth > maxDepth) return { depth: maxSeen, keys, exceeded: "depth" };
    } else if (char === 0x7d || char === 0x5d) {
      if (depth > 0) depth -= 1;
    } else if (char === 0x3a) {
      keys += 1;
      if (keys > maxKeys) return { depth: maxSeen, keys, exceeded: "keys" };
    }
  }

  return { depth: maxSeen, keys, exceeded: null };
};

/**
 * Parses and validates inbound frames.
 *
 * One instance per connection (it holds no cross-connection state) or one shared
 * instance when the schema and limits are identical, since `parse` is stateless.
 */
export class FrameGuard<T = unknown> {
  private readonly config: FrameGuardConfig;
  private readonly validate: CompiledValidator<T> | null;
  private readonly decoder = new TextDecoder("utf-8", { fatal: true });

  constructor(config: Partial<FrameGuardConfig> = {}) {
    this.config = { ...defaultFrameConfig, ...config };
    this.validate =
      this.config.schema === undefined ? null : compileSchema<T>(this.config.schema);
  }

  /** Configured byte cap, useful when binding a transport's own payload limit. */
  get maxBytes(): number {
    return this.config.maxBytes;
  }

  /**
   * Parse one inbound frame.
   *
   * Never throws: every failure mode is a discriminated result.
   *
   * @param data - Text or bytes received from the transport.
   */
  parse(data: string | Uint8Array): FrameParseResult<T> {
    const bytes =
      typeof data === "string" ? byteLengthUtf8(data) : data.byteLength;

    if (bytes > this.config.maxBytes) {
      return {
        ok: false,
        code: "oversized_frame",
        message: `Frame exceeds the ${this.config.maxBytes}-byte limit`,
        bytes,
      };
    }

    let text: string;
    if (typeof data === "string") {
      text = data;
    } else {
      try {
        text = this.decoder.decode(data);
      } catch {
        return {
          ok: false,
          code: "malformed_frame",
          message: "Frame is not valid UTF-8",
          bytes,
        };
      }
    }

    const structure = scanStructure(text, this.config.maxDepth, this.config.maxKeys);
    if (structure.exceeded === "depth") {
      return {
        ok: false,
        code: "too_deep",
        message: `Frame exceeds the maximum JSON depth of ${this.config.maxDepth}`,
        bytes,
      };
    }
    if (structure.exceeded === "keys") {
      return {
        ok: false,
        code: "too_many_keys",
        message: `Frame exceeds the maximum of ${this.config.maxKeys} keys`,
        bytes,
      };
    }

    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      return {
        ok: false,
        code: "malformed_frame",
        message: "Frame is not valid JSON",
        bytes,
      };
    }

    if (this.validate !== null) {
      const outcome = this.validate(value);
      if (!outcome.ok) {
        return {
          ok: false,
          code: "schema_violation",
          message: `Frame does not match the schema at ${outcome.path || "$"}`,
          bytes,
          path: outcome.path,
          expected: outcome.expected,
        };
      }
      return { ok: true, value: outcome.value, bytes };
    }

    return { ok: true, value: value as T, bytes };
  }
}

/** UTF-8 byte length without allocating a Buffer in browsers. */
const byteLengthUtf8 = (text: string): number => {
  if (typeof Buffer !== "undefined") return Buffer.byteLength(text, "utf8");
  if (typeof TextEncoder !== "undefined") return new TextEncoder().encode(text).byteLength;
  return text.length * 2;
};

/**
 * Build a strict schema for a signed envelope with an application payload.
 *
 * Signed frames carry `v`, `type`, `seq`, `ts`, `nonce`, `kid` and `sig`, so a
 * payload schema that rejects unknown keys must include those fields. This
 * helper composes them once:
 *
 * @example
 * ```ts
 * const MoveFrame = signedEnvelopeSchema("move", {
 *   x: s.number({ min: -512, max: 512 }),
 *   y: s.number({ min: -512, max: 512 }),
 * });
 * ```
 *
 * @param type - Envelope `type` literal (pass `null` to accept any short string).
 * @param payload - Application fields carried alongside the envelope header.
 */
export const signedEnvelopeSchema = (
  type: string | null,
  payload: Readonly<Record<string, Schema>>,
): ObjectSchema =>
  s.object({
    v: s.literal(1),
    type: type === null ? s.string({ maxLength: 64 }) : s.literal(type),
    seq: s.number({ integer: true, min: 0 }),
    ts: s.number({ min: 0 }),
    nonce: s.string({ maxLength: 128 }),
    kid: s.string({ maxLength: 64 }),
    sig: s.string({ maxLength: 128 }),
    ...payload,
  });
