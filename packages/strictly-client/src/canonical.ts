/**
 * Canonical JSON, byte-identical to the server's implementation.
 *
 * Signatures cover a canonical serialisation (sorted keys, no whitespace, no
 * `undefined` members) so key order and JS engine differences cannot break
 * verification.
 *
 * @packageDocumentation
 */

/** Serialise a value deterministically (sorted object keys). */
export const canonicalJson = (value: unknown): string => {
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
        for (const item of value) parts.push(canonicalJson(item === undefined ? null : item));
        return `[${parts.join(",")}]`;
      }
      const record = value as Record<string, unknown>;
      const parts: string[] = [];
      for (const key of Object.keys(record).sort()) {
        const item = record[key];
        if (item === undefined) continue;
        parts.push(`${JSON.stringify(key)}:${canonicalJson(item)}`);
      }
      return `{${parts.join(",")}}`;
    }
    default:
      return "null";
  }
};
