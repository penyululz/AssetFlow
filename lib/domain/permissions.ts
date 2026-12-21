/**
 * What a signed-in person may do, decided on the server and nowhere else (3.4 Stage 2, spec 5.5).
 *
 * A permission is either per site (granted for one site, or for all sites) or for the whole workspace (granted only
 * by an all-sites grant). A grant for one site never widens another site's. Nothing is allowed unless a grant says so.
 */

export const PERMISSION_SCOPE = {
  "inventory.view": "site",
  "inventory.create": "site",
  "inventory.edit": "site",
  "inventory.archive": "site",
  "inventory.delete": "site",
  "loans.request": "site",
  "loans.handout": "site",
  "repairs.work": "site",
  "inspections.perform": "site",
  "inspections.review": "site",
  "audits.perform": "site",
  "stock.adjust": "site",
  "purchasing.request": "site",
  "purchasing.approve": "site",
  "finance.view": "site",
  "finance.export": "site",
  "reports.view": "site",
  "reports.export": "site",
  "people.view": "workspace",
  "people.edit": "workspace",
  "sites.manage": "workspace",
  "reference.manage": "workspace",
  "settings.workspace": "workspace",
  "accounts.manage": "workspace",
  "access.grant": "workspace",
  "sessions.administer": "workspace",
  "activity.view": "workspace",
  "backup.manage": "workspace",
  "backup.health": "workspace",
  "finance.edit": "site",
  "purchasing.order": "site",
  "purchasing.receive": "site",
  "licences.manage": "site",
  "licences.reveal": "site",
  "tickets.submit": "site",
  "tickets.work": "site",
  "tickets.assign": "site",
  "transfers.dispatch": "site",
  "transfers.receive": "site",
  "imports.run": "site",
  "maintenance.schedule": "site",
} as const satisfies Record<string, "site" | "workspace">;

export type Permission = keyof typeof PERMISSION_SCOPE;
export const ALL_PERMISSIONS = Object.keys(PERMISSION_SCOPE) as Permission[];

export type RoleKey = "administrator" | "technician" | "approver" | "requester";

// Freeze the Stage 3 defaults. Extending the catalogue must never widen existing grants.
const administratorDefaults: Permission[] = [
  "inventory.view", "inventory.create", "inventory.edit", "inventory.archive", "inventory.delete",
  "loans.request", "loans.handout", "repairs.work", "inspections.perform", "inspections.review",
  "audits.perform", "stock.adjust", "purchasing.request", "purchasing.approve", "reports.view", "reports.export",
  "people.view", "people.edit", "sites.manage", "reference.manage", "settings.workspace", "accounts.manage",
  "access.grant", "sessions.administer", "activity.view", "backup.manage",
];

/** Site and workspace capabilities may be assigned separately, without a second role home. */
export const OPTIONAL_ACCESS = {
  "finance.view":"View financial records",
  "finance.edit":"Edit financial records",
  "finance.export":"Export financial records",
  "backup.health":"View private backup health",
  "purchasing.order":"Place purchase orders",
  "purchasing.receive":"Receive purchases",
  "licences.manage":"Manage licences and seats",
  "licences.reveal":"View licence keys",
  "tickets.submit":"Submit and follow own faults",
  "tickets.work":"Work assigned tickets",
  "tickets.assign":"Assign and escalate tickets",
  "transfers.dispatch":"Send transfers",
  "transfers.receive":"Receive transfers",
  "imports.run":"Import a workbook",
  "maintenance.schedule":"Manage maintenance schedules",
} as const satisfies Partial<Record<Permission,string>>;

/** Starting defaults from brief §7. Narrower roles and explicit grants can be added later. */
export const BUILT_IN_ROLES: Record<RoleKey, { name: string; permissions: Permission[] }> = {
  administrator: { name: "Administrator", permissions: administratorDefaults },
  technician: {
    name: "Technician",
    permissions: ["inventory.view", "inventory.create", "inventory.edit", "inventory.archive", "loans.handout", "repairs.work", "inspections.perform", "audits.perform", "stock.adjust", "reports.view"],
  },
  approver: { name: "Approver", permissions: ["inventory.view", "inspections.review", "purchasing.approve", "reports.view", "reports.export"] },
  requester: { name: "Requester", permissions: ["loans.request", "purchasing.request"] },
};

/** One role held at one site, or at every site when `labId` is null. */
export type Grant = { roleKey: string; permissions: Permission[]; labId: string | null };

/** The standalone operator holds everything except running other people's accounts. */
export const STANDALONE_EXCLUDED: Permission[] = ["accounts.manage", "access.grant", "sessions.administer"];

const covers = (grant: Grant, permission: Permission, labId: string | null) =>
  grant.permissions.includes(permission) && (grant.labId === null || (PERMISSION_SCOPE[permission] === "site" && labId !== null && grant.labId === labId));

/** May the holder of these grants do `permission` at `labId` (null for something not tied to a site)? */
export function can(grants: Grant[], permission: Permission, labId: string | null): boolean {
  return grants.some((grant) => covers(grant, permission, labId));
}

/** The sites where `permission` is held: "all", or the site ids in first-granted order. */
export function labsFor(grants: Grant[], permission: Permission): "all" | string[] {
  const labs: string[] = [];
  for (const grant of grants) {
    if (!grant.permissions.includes(permission)) continue;
    if (grant.labId === null) return "all";
    if (PERMISSION_SCOPE[permission] === "site" && !labs.includes(grant.labId)) labs.push(grant.labId);
  }
  return labs;
}
