import type { Classification } from "./reference";

/** True when the name reads like a computer, so its specification fields are offered without asking. */
export const looksLikeComputer = (name: string) => /\b(pc|computer|laptop|notebook|desktop|server|workstation|imac|macbook|chromebook)\b/i.test(name);

/**
 * Whether an item's form shows the IT-only fields: IP address, AnyDesk ID and computer specifications.
 * A tool, a cable or a box of gloves has no IP address, so these stay out of the way unless the item is IT equipment.
 * Nothing already stored is ever hidden.
 */
export function showsItFields(
  item: { kind: string; name: string; productTypeId: string; stored: boolean },
  classification: Classification | null,
): boolean {
  if (item.stored) return true;
  if (item.kind === "supply") return false;
  if (item.productTypeId) {
    // While the lists are loading the answer is not known; showing the fields is the safe way round.
    if (!classification) return true;
    const type = classification.types.find((option) => option.id === item.productTypeId);
    const category = classification.categories.find((option) => option.id === type?.parentId);
    const group = classification.groups.find((option) => option.id === category?.parentId);
    return group ? group.seedKey === "product_group.it" : true;
  }
  return looksLikeComputer(item.name);
}
