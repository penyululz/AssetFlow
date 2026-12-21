import { expect } from "vitest";
type Query = (sql: string) => Promise<unknown[]>;
// Neither the original database nor its restored copy should contain hosted identities.
export async function checkRecovery(query: Query) {
  expect(await query("select to_regclass('public.accounts') as identities")).toEqual([{ identities: null }]);
}
export const seedRecovery = checkRecovery;
