/**
 * Parts of the app a site may not use, which can be taken out of the menu under Settings.
 * Hiding a part only takes it out of the menu, the command palette and the Maintenance page's links:
 * its records are kept, its pages still open from a link, and anything overdue in it is still reported under Needs attention.
 * The core of the app (sites, places, inventory, inspections, issues and work orders, reports) cannot be hidden.
 */
export const OPTIONAL_PARTS = [
  { key: "transfers", label: "Transfers", href: "/transfers", hint: "Moving items between sites." },
  { key: "checkouts", label: "Loans", href: "/checkouts", hint: "Lending equipment to people." },
  { key: "procurement", label: "Purchases", href: "/purchases", hint: "Purchase requests and deliveries." },
  { key: "licences", label: "Licences", href: "/licences", hint: "Software licences and their seats." },
] as const;

export type PartKey = (typeof OPTIONAL_PARTS)[number]["key"];

/** Only known part names, each once, in the list's order: anything else stored is ignored. */
export const knownParts = (value: unknown): PartKey[] =>
  Array.isArray(value) ? OPTIONAL_PARTS.map((part) => part.key).filter((key) => value.includes(key)) : [];

/** The menu addresses of the hidden parts, for leaving them out of the menu. */
export const hiddenHrefs = (hidden: readonly string[]) => new Set<string>(OPTIONAL_PARTS.filter((part) => hidden.includes(part.key)).map((part) => part.href));
