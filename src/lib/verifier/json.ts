import type { JsonObject, JsonValue } from "../types";

/** Exact base-ten representation for finite numbers and JSON number lexemes. */
export interface Decimal { coefficient: bigint; exponent: number }

export function decimal(lexeme: string): Decimal {
  const [mantissa, power = "0"] = lexeme.toLowerCase().split("e");
  const fractionLength = mantissa.split(".")[1]?.length ?? 0;
  const digits = mantissa.replace(/[-.]/g, "").replace(/^0+/, "");
  if (!digits) return { coefficient: BigInt(0), exponent: 0 };
  const significant = digits.replace(/0+$/, "");
  return {
    coefficient: BigInt((mantissa.startsWith("-") ? "-" : "") + significant),
    exponent: Number(power) - fractionLength + digits.length - significant.length,
  };
}

export function addDecimals(a: Decimal, b: Decimal): Decimal {
  const exponent = Math.min(a.exponent, b.exponent);
  return {
    coefficient: a.coefficient * BigInt(10) ** BigInt(a.exponent - exponent)
      + b.coefficient * BigInt(10) ** BigInt(b.exponent - exponent),
    exponent,
  };
}

export function compareDecimals(a: Decimal, b: Decimal): bigint {
  return addDecimals(a, { ...b, coefficient: -b.coefficient }).coefficient;
}

export function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return value !== undefined && value !== null && typeof value === "object" && !Array.isArray(value);
}

export function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

export function pointer(path: string, key: string | number): string {
  return `${path}/${String(key).replace(/~/g, "~0").replace(/\//g, "~1")}`;
}

/**
 * Accept exactly one JSON document (optionally in a single complete Markdown
 * fence). Reject duplicate keys, lossy numbers, trailing values and oversized
 * documents before sending data to a verifier.
 */
export function parseStrictJson(raw: string, allowFence = true): JsonValue {
  if (raw.length > 1_000_000) throw new Error("JSON exceeds verifier limit");
  const text = raw.replace(/^[ \t\r\n]+|[ \t\r\n]+$/g, "");
  const fenced = allowFence && /^```(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(text);
  const source = fenced ? fenced[1] : text;
  const token = /[ \t\r\n]*("(?:[^"\\\u0000-\u001f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?|true|false|null|[{}[\],:])/y;
  let current: string | undefined;
  let end = 0;
  function advance() {
    const match = token.exec(source);
    current = match?.[1];
    if (match) end = token.lastIndex;
  }
  const at = () => current;
  function take(expected: string) {
    if (at() !== expected) throw new Error("Unexpected JSON token");
    advance();
  }
  function value(depth: number): JsonValue {
    if (depth > 64) throw new Error("JSON nesting exceeds verifier limit");
    const next = at();
    advance();
    if (next === "{") {
      const entries: [string, JsonValue][] = [];
      const seen = new Set<string>();
      if (at() !== "}") {
        do {
          const key = at();
          if (!key?.startsWith('"')) throw new Error("Expected JSON object key");
          const decoded: string = JSON.parse(key);
          if (seen.has(decoded)) throw new Error("Duplicate JSON object key");
          seen.add(decoded);
          advance();
          take(":");
          entries.push([decoded, value(depth + 1)]);
          if (at() !== ",") break;
          advance();
        } while (true);
      }
      take("}");
      return Object.fromEntries(entries);
    }
    if (next === "[") {
      const items: JsonValue[] = [];
      if (at() !== "]") {
        do {
          items.push(value(depth + 1));
          if (at() !== ",") break;
          advance();
        } while (true);
      }
      take("]");
      return items;
    }
    if (next === "true") return true;
    if (next === "false") return false;
    if (next === "null") return null;
    if (next?.startsWith('"')) return JSON.parse(next) as string;
    if (next && /^-?\d/.test(next)) {
      if (next.length > 128) throw new Error("JSON number exceeds verifier limit");
      const number = Number(next);
      if (!Number.isFinite(number) || (Number.isInteger(number) && !Number.isSafeInteger(number))) {
        throw new Error("JSON number outside safe range");
      }
      const input = decimal(next);
      const converted = decimal(String(number));
      if (input.coefficient === converted.coefficient && input.exponent === converted.exponent) return number;
      throw new Error("Lossy JSON number");
    }
    throw new Error("Expected JSON value");
  }

  advance();
  const result = value(0);
  if (at() !== undefined || /[^ \t\r\n]/.test(source.slice(end))) throw new Error("Trailing JSON content");
  return result;
}
