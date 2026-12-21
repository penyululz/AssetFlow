import type pg from "pg";
import type { Settings } from "./config";
import type { Secrets } from "./secrets";
import type { Journal } from "./backup-state";

export const transientTables: string[] = [];
export const runExtraCommand = async (_command?: string) => false;
export const workspaceMode = async (_client: pg.Client): Promise<string> => "standalone";
export function publishHealth(_journal: Journal) {}
export function finishConversion(_root: string): never {
  throw Error("This workspace needs AssetFlow Professional.");
}
export async function holdAccess(_config: Settings, _secrets: Secrets, converting: boolean) {
  if (converting) throw Error("This workspace needs AssetFlow Professional.");
}
