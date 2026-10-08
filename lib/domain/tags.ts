export const KINDS = ["equipment", "tool", "supply"] as const;
export type Kind = (typeof KINDS)[number];

export function kindLetter(kind: Kind): "E" | "T" | "S" {
  return kind === "equipment" ? "E" : kind === "tool" ? "T" : "S";
}

/** L2-E-003. Numbers above 999 simply grow; nothing is truncated or recycled. */
export function formatTag(labCode: string, kind: Kind, number: number): string {
  return `${labCode}-${kindLetter(kind)}-${String(number).padStart(3, "0")}`;
}
