/** What the address of a list of assets asks for. Shared by the list and its download, so a file holds what the screen shows. */
import { KINDS, type Kind } from "@/lib/domain/tags";
import { UUID } from "../query-helpers";
import { equipmentGroups, SORTS, STATES, type InventoryQuery, type Sort } from "./inventory";

/** A comma-separated filter value: any of the listed IDs matches. */
const list = (value: string | null) => (value ? value.split(",").filter((entry) => entry === "none" || UUID.test(entry)).slice(0, 50) : undefined);
/** A value that is not one of the choices is ignored, never an error: an old bookmark still opens the list. */
const one = <T extends string>(choices: readonly T[], value: string | null) => choices.find((choice) => choice === value);

export function inventoryQuery(query: URLSearchParams): InventoryQuery {
  const id = (key: string) => (UUID.test(query.get(key) ?? "") ? query.get(key)! : undefined);
  return {
    bucket: one(equipmentGroups, query.get("bucket")),
    labId: id("lab"),
    q: query.get("q") ?? undefined,
    kind: one<Kind>(KINDS, query.get("kind")),
    sort: one<Sort>(SORTS, query.get("sort")),
    archived: query.get("archived") === "1",
    archivedOnly: query.get("archived") === "only",
    equipmentOnly: query.get("bucket") === "equipment",
    needsMaintenance: query.get("needs") === "1",
    lendable: query.get("bucket") === "lend",
    state: one(STATES, query.get("state")),
    productGroups: list(query.get("pgroup")),
    productCategories: list(query.get("pcat")),
    productTypes: list(query.get("ptype")),
    placeId: id("place"),
    personId: query.get("person") === "none" ? "none" : id("person"),
    warranty: one(["soon", "expired", "none"] as const, query.get("warranty")),
    verified: one(["3m", "6m", "12m", "never"] as const, query.get("verified")),
    conditions: list(query.get("cond")),
    physicalConditions: list(query.get("phys")),
    issueTypes: list(query.get("issue")),
    actions: list(query.get("action")),
    cursor: query.get("cursor") ?? undefined,
  };
}
