import { createHash } from "node:crypto";

function canonical(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") {
    const source = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.keys(source)
        .filter((key) => source[key] !== undefined)
        .sort()
        .map((key) => [key, canonical(source[key])]),
    );
  }
  return value;
}

/** Stable hash of a write request, used to tell an identical retry from a changed one. */
export function fingerprint(action: string, payload: unknown): string {
  return createHash("sha256").update(JSON.stringify([action, canonical(payload)])).digest("hex");
}
