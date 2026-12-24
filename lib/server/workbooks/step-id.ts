import { createHash } from "node:crypto";

/** A request identity that is the same every time the same step of the same job is run. */
export function stepId(jobId: string, step: string): string {
  const hex = createHash("sha256").update(`${jobId}|${step}`).digest("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-8${hex.slice(17, 20)}-${hex.slice(20, 32)}`;
}
