import { createHash } from "node:crypto";

/** Sort object keys recursively; preserve array order and JSON's undefined semantics. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, child: unknown) => {
    if (child === null || typeof child !== "object" || Array.isArray(child)) return child;
    const record = child as Record<string, unknown>;
    return Object.fromEntries(Object.keys(record).sort().map((key) => [key, record[key]]));
  });
}

export function sha256(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}
