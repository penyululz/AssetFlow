import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  date,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const id = () => uuid("id").primaryKey().defaultRandom();
const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();
const updatedAt = () => timestamp("updated_at", { withTimezone: true }).notNull().defaultNow();
const version = () => integer("version").notNull().default(1);
const archivedAt = () => timestamp("archived_at", { withTimezone: true });

export const organisation = pgTable("organisation", {
  id: id(),
  name: text("name").notNull(),
  // Stable identity of this installation; kept when the system is moved to another host.
  systemId: uuid("system_id").notNull().defaultRandom(),
  createdAt: createdAt(),
});

export const users = pgTable(
  "users",
  {
    id: id(),
    name: text("name").notNull(),
    login: text("login").notNull(),
    passwordHash: text("password_hash").notNull(),
    role: text("role").notNull(),
    mustChangePassword: boolean("must_change_password").notNull().default(false),
    active: boolean("active").notNull().default(true),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("users_login_lower_uq").on(sql`lower(${t.login})`),
    // A requester submits and follows their own tickets and has no inventory access.
    check("users_role_ck", sql`${t.role} in ('administrator','technician','approver','requester')`),
  ],
);

export const sessions = pgTable(
  "sessions",
  {
    id: id(),
    tokenHash: text("token_hash").notNull(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }).notNull().defaultNow(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("sessions_token_hash_uq").on(t.tokenHash), index("sessions_user_idx").on(t.userId)],
);

export const loginAttempts = pgTable(
  "login_attempts",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    loginLower: text("login_lower").notNull(),
    ip: text("ip").notNull(),
    success: boolean("success").notNull(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("login_attempts_lookup_idx").on(t.loginLower, t.at)],
);

export const labs = pgTable(
  "labs",
  {
    id: id(),
    number: integer("number").notNull(),
    code: text("code").notNull(),
    name: text("name").notNull(),
    location: text("location"),
    capacity: integer("capacity"),
    version: version(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("labs_number_uq").on(t.number),
    uniqueIndex("labs_code_lower_uq").on(sql`lower(${t.code})`),
    uniqueIndex("labs_name_lower_uq").on(sql`lower(${t.name})`),
  ],
);

export const labAssignments = pgTable(
  "lab_assignments",
  {
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.labId] }), index("lab_assignments_lab_idx").on(t.labId)],
);

export const itemNames = pgTable(
  "item_names",
  {
    id: id(),
    name: text("name").notNull(),
    // lower-cased, trimmed, inner whitespace collapsed; see lib/domain/names.ts
    normalized: text("normalized").notNull(),
    createdBy: uuid("created_by").references(() => users.id),
    version: version(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("item_names_normalized_uq").on(t.normalized)],
);

export const items = pgTable(
  "items",
  {
    // Goes up every time the number of units in the record changes, so an assessment can tell whether it still describes the same pool.
    poolRevision: integer("pool_revision").notNull().default(1),
    // The item this one is fitted in or attached to (a memory module in a PC, a lens on a camera). It goes where its parent goes.
    parentId: uuid("parent_id"),
    // Where in the lab it is kept (a room, a store room, a cabinet). Null when not recorded.
    placeId: uuid("place_id"),
    // True when someone chose "Anywhere in the site": it has no fixed place, which is not the same as a place nobody recorded.
    wholeSite: boolean("whole_site").notNull().default(false),
    // Values of the custom fields defined for its product type, keyed by custom field ID.
    custom: jsonb("custom"),
    // Stated when a record is made for something the lab already had (an import of earlier weekly reports):
    // the date from which the lab says it has had it. Its history before the record was made is marked as assumed.
    inLabSince: date("in_lab_since"),
    id: id(),
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    nameId: uuid("name_id")
      .notNull()
      .references(() => itemNames.id),
    kind: text("kind").notNull(),
    tracking: text("tracking").notNull(),
    quantity: integer("quantity").notNull(),
    stockUnit: text("stock_unit"),
    tag: text("tag").notNull(),
    location: text("location"),
    model: text("model"),
    serial: text("serial"),
    purchaseDate: date("purchase_date"),
    notes: text("notes"),
    teachingUse: text("teaching_use"),
    coreRole: text("core_role"),
    specs: jsonb("specs"),
    ipAddress: text("ip_address"),
    anydeskId: text("anydesk_id"),
    // active, retired (kept but out of use) or disposed (gone). Distinct from archiving a record made by mistake.
    lifecycle: text("lifecycle").notNull().default("active"),
    retiredAt: timestamp("retired_at", { withTimezone: true }),
    retireReason: text("retire_reason"),
    // Set while the item is listed on a transfer that has been dispatched and not yet received.
    transitOrderId: uuid("transit_order_id"),
    // For a group created when part of another group was transferred: the record it was split from.
    splitFromItemId: uuid("split_from_item_id"),
    // The most specific product classification; its category and group are its ancestors. Null means not recorded.
    productTypeId: uuid("product_type_id"),
    version: version(),
    archivedAt: archivedAt(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    // Tags are unique across the organisation, archived items included, and never recycled.
    uniqueIndex("items_tag_lower_uq").on(sql`lower(${t.tag})`),
    index("items_lab_created_idx").on(t.labId, t.createdAt, t.id),
    index("items_name_idx").on(t.nameId),
    check("items_kind_ck", sql`${t.kind} in ('equipment','tool','supply')`),
    check("items_lifecycle_ck", sql`${t.lifecycle} in ('active','retired','disposed','lost')`),
    check("items_tracking_ck", sql`${t.tracking} in ('individual','group','stock')`),
    // "Anywhere in the site" and a particular place cannot both be true.
    check("items_whole_site_ck", sql`not ${t.wholeSite} or ${t.placeId} is null`),
    check("items_quantity_ck", sql`${t.quantity} >= 0`),
    check("items_individual_ck", sql`${t.tracking} <> 'individual' or ${t.quantity} = 1`),
    check("items_group_ck", sql`${t.tracking} <> 'group' or ${t.quantity} >= 1`),
    check("items_supply_ck", sql`(${t.kind} = 'supply') = (${t.tracking} = 'stock')`),
    check("items_stock_unit_ck", sql`${t.tracking} <> 'stock' or ${t.stockUnit} is not null`),
  ],
);

export const tagCounters = pgTable(
  "tag_counters",
  {
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    kind: text("kind").notNull(),
    lastNumber: integer("last_number").notNull(),
  },
  (t) => [primaryKey({ columns: [t.labId, t.kind] })],
);

export const mutationRequests = pgTable(
  "mutation_requests",
  {
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    requestId: uuid("request_id").notNull(),
    action: text("action").notNull(),
    fingerprint: text("fingerprint").notNull(),
    result: jsonb("result"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.actorId, t.requestId] })],
);

export const auditEvents = pgTable(
  "audit_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    actorId: uuid("actor_id"),
    action: text("action").notNull(),
    entity: text("entity").notNull(),
    // text, not uuid: singletons such as "campus" are audited too
    entityId: text("entity_id").notNull(),
    labId: uuid("lab_id"),
    detail: jsonb("detail"),
  },
  (t) => [index("audit_entity_idx").on(t.entity, t.entityId)],
);

// Append-only feed behind the cheap change poll (GET /api/changes?since=).
export const changes = pgTable(
  "changes",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    at: timestamp("at", { withTimezone: true }).notNull().defaultNow(),
    entity: text("entity").notNull(),
    entityId: text("entity_id").notNull(),
    labId: uuid("lab_id"),
  },
  (t) => [index("changes_lab_idx").on(t.labId, t.id)],
);

// Every change to a supply's balance. The balance on the item is the sum of these rows.
export const stockMovements = pgTable(
  "stock_movements",
  {
    id: id(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    kind: text("kind").notNull(),
    delta: integer("delta").notNull(),
    balanceAfter: integer("balance_after").notNull(),
    note: text("note"),
    effectiveDate: date("effective_date").notNull().defaultNow(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("stock_movements_item_idx").on(t.itemId, t.createdAt),
    check("stock_movements_kind_ck", sql`${t.kind} in ('opening','receive','use','adjust','dispose','transfer_out','transfer_in')`),
    check("stock_movements_balance_ck", sql`${t.balanceAfter} >= 0`),
  ],
);

// A move of an item from one lab to another. Location changes; identity, tag and ownership do not.
export const transfers = pgTable(
  "transfers",
  {
    id: id(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    fromLabId: uuid("from_lab_id")
      .notNull()
      .references(() => labs.id),
    toLabId: uuid("to_lab_id")
      .notNull()
      .references(() => labs.id),
    quantity: integer("quantity").notNull(),
    note: text("note"),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("transfers_item_idx").on(t.itemId, t.createdAt), check("transfers_labs_ck", sql`${t.fromLabId} <> ${t.toLabId}`)],
);

// A dispatched transfer of one or more items from one lab to another.
export const transferOrders = pgTable(
  "transfer_orders",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    fromLabId: uuid("from_lab_id")
      .notNull()
      .references(() => labs.id),
    toLabId: uuid("to_lab_id")
      .notNull()
      .references(() => labs.id),
    status: text("status").notNull().default("in_transit"),
    note: text("note"),
    closeNote: text("close_note"),
    discrepancy: boolean("discrepancy").notNull().default(false),
    // Closed under the earlier rule that put undelivered units back on the sender's balance without evidence. Needs review.
    legacyRestored: boolean("legacy_restored").notNull().default(false),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (t) => [
    index("transfer_orders_labs_idx").on(t.fromLabId, t.toLabId),
    check("transfer_orders_status_ck", sql`${t.status} in ('in_transit','partially_received','closed_unresolved','received','cancelled')`),
    check("transfer_orders_labs_ck", sql`${t.fromLabId} <> ${t.toLabId}`),
  ],
);

export const transferLines = pgTable(
  "transfer_lines",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => transferOrders.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    quantity: integer("quantity").notNull(),
    receivedQuantity: integer("received_quantity").notNull().default(0),
    // Units that did not arrive and were put back on the source lab's books when the transfer was closed or cancelled.
    returnedQuantity: integer("returned_quantity").notNull().default(0),
    // Units confirmed lost and written off by an authorised person.
    writtenOffQuantity: integer("written_off_quantity").notNull().default(0),
    // True when only part of a grouped record was sent: the units left the source record's quantity at dispatch.
    split: boolean("split").notNull().default(false),
    // For supplies: the destination lab's stock record that received the units.
    receivedItemId: uuid("received_item_id").references(() => items.id),
    receivedBy: uuid("received_by").references(() => users.id),
    receivedAt: timestamp("received_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("transfer_lines_order_item_uq").on(t.orderId, t.itemId),
    check("transfer_lines_quantity_ck", sql`${t.quantity} >= 1`),
    check("transfer_lines_accounted_ck", sql`${t.receivedQuantity} >= 0 and ${t.returnedQuantity} >= 0 and ${t.writtenOffQuantity} >= 0 and ${t.receivedQuantity} + ${t.returnedQuantity} + ${t.writtenOffQuantity} <= ${t.quantity}`),
  ],
);

// One weekly inspection of one lab. The week is identified by its Friday.
export const inspections = pgTable(
  "inspections",
  {
    id: id(),
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    weekEnding: date("week_ending").notNull(),
    status: text("status").notNull().default("draft"),
    notes: text("notes"),
    // "Nothing to report" for maintenance and incidents is a statement someone makes, not the absence of entries.
    noIncidentsDeclared: boolean("no_incidents_declared").notNull().default(false),
    // The checklist version this week answers. Pinned on first use so later template edits never change it.
    checklistTemplateId: uuid("checklist_template_id"),
    // How many times this week has been submitted. Each submission stores a revision.
    revision: integer("revision").notNull().default(0),
    submittedBy: uuid("submitted_by").references(() => users.id),
    submittedAt: timestamp("submitted_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("inspections_lab_week_uq").on(t.labId, t.weekEnding),
    check("inspections_status_ck", sql`${t.status} in ('draft','submitted','returned','approved')`),
    check("inspections_friday_ck", sql`extract(isodow from ${t.weekEnding}) = 5`),
  ],
);

// What was seen for one non-overlapping group of units of an item at one check.
// Presence and condition are separate facts. A replaced entry is kept and marked superseded.
export const observations = pgTable(
  "observations",
  {
    id: id(),
    inspectionId: uuid("inspection_id")
      .notNull()
      .references(() => inspections.id),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    quantity: integer("quantity").notNull(),
    presence: text("presence").notNull(),
    condition: text("condition").notNull(),
    note: text("note"),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    checkedBy: uuid("checked_by")
      .notNull()
      .references(() => users.id),
    // Set when this entry was made by "Confirm unchanged" from an earlier observation.
    carriedFrom: uuid("carried_from"),
    // True when nobody looked: the week was submitted without this item being touched, so its last result was
    // carried over automatically. Such an entry keeps the date and person of the check it was copied from.
    autoCarried: boolean("auto_carried").notNull().default(false),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    index("observations_inspection_item_idx").on(t.inspectionId, t.itemId),
    index("observations_item_idx").on(t.itemId),
    check("observations_auto_carried_ck", sql`not ${t.autoCarried} or ${t.carriedFrom} is not null`),
    check("observations_quantity_ck", sql`${t.quantity} >= 1`),
    check("observations_presence_ck", sql`${t.presence} in ('present','missing','loaned','under_repair')`),
    check("observations_condition_ck", sql`${t.condition} in ('working','needs_repair','not_working','incomplete','not_tested')`),
    check("observations_missing_ck", sql`${t.presence} <> 'missing' or ${t.condition} = 'not_tested'`),
  ],
);

// How units that did not arrive on a transfer were accounted for. Append-only; each row is evidence.
export const transferResolutions = pgTable(
  "transfer_resolutions",
  {
    id: id(),
    orderId: uuid("order_id")
      .notNull()
      .references(() => transferOrders.id),
    lineId: uuid("line_id")
      .notNull()
      .references(() => transferLines.id),
    kind: text("kind").notNull(),
    quantity: integer("quantity").notNull(),
    note: text("note").notNull(),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [
    index("transfer_resolutions_order_idx").on(t.orderId),
    check("transfer_resolutions_kind_ck", sql`${t.kind} in ('returned_to_sender','never_dispatched','written_off','reported_lost')`),
    check("transfer_resolutions_quantity_ck", sql`${t.quantity} >= 1`),
  ],
);

// The fields that have a list of choices (condition, priority, licence facets, product hierarchy levelsâ€¦).
export const refFields = pgTable("ref_fields", {
  key: text("key").primaryKey(),
  label: text("label").notNull(),
  description: text("description"),
  // single or multiple, where the field is recorded on a record
  selection: text("selection"),
  storedOn: text("stored_on"),
  sortOrder: integer("sort_order").notNull().default(0),
});

// One choice in one field. The ID never changes; the label may be renamed. seed_key identifies
// choices that came with the product, so re-seeding never duplicates them or overwrites edits.
export const refOptions = pgTable(
  "ref_options",
  {
    id: id(),
    field: text("field")
      .notNull()
      .references(() => refFields.key),
    seedKey: text("seed_key"),
    label: text("label").notNull(),
    description: text("description"),
    parentId: uuid("parent_id"),
    sortOrder: integer("sort_order").notNull().default(0),
    // Product types only: the middle part of new asset tags of this type (L1-PC-001). Null keeps the kind letter (L1-E-001).
    tagPrefix: text("tag_prefix"),
    version: version(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    uniqueIndex("ref_options_seed_key_uq").on(t.seedKey),
    index("ref_options_field_idx").on(t.field, t.parentId, t.sortOrder),
    // Two to five capitals or digits, starting with a capital: never one letter, so it cannot be mistaken for E, T or S.
    check("ref_options_tag_prefix_ck", sql`${t.tagPrefix} is null or (${t.field} = 'product_type' and ${t.tagPrefix} ~ '^[A-Z][A-Z0-9]{1,4}$')`),
  ],
);

// Every tag an item has ever had. A tag belongs to one item for good, even after the item is renamed,
// so a label that is still stuck on a device can never come to mean a different record.
export const itemTags = pgTable("item_tags", {
  tagLower: text("tag_lower").primaryKey(),
  itemId: uuid("item_id")
    .notNull()
    .references(() => items.id),
  createdAt: createdAt(),
});

// A problem with an item. It keeps one identity and its original date from the day it is first
// identified until it is resolved, however many weekly reports mention it.
export const issues = pgTable(
  "issues",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    summary: text("summary").notNull(),
    affectedQuantity: integer("affected_quantity").notNull(),
    resolvedQuantity: integer("resolved_quantity").notNull().default(0),
    status: text("status").notNull().default("open"),
    firstIdentified: date("first_identified").notNull(),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
  },
  (t) => [
    index("issues_item_idx").on(t.itemId, t.status),
    check("issues_status_ck", sql`${t.status} in ('open','resolved')`),
    check("issues_quantity_ck", sql`${t.affectedQuantity} >= 1 and ${t.resolvedQuantity} >= 0 and ${t.resolvedQuantity} <= ${t.affectedQuantity}`),
  ],
);

export const issueTypeLinks = pgTable(
  "issue_type_links",
  {
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id),
    optionId: uuid("option_id")
      .notNull()
      .references(() => refOptions.id),
  },
  (t) => [primaryKey({ columns: [t.issueId, t.optionId] })],
);

export const issueEvents = pgTable(
  "issue_events",
  {
    // The lab the item was in when this happened. Null only for events recorded before this was kept.
    labId: uuid("lab_id").references(() => labs.id),
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    issueId: uuid("issue_id")
      .notNull()
      .references(() => issues.id),
    kind: text("kind").notNull(),
    quantity: integer("quantity"),
    note: text("note"),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    // The wall-clock moment the event was recorded, taken after the item was locked: the same clock item history uses.
    at: timestamp("at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index("issue_events_issue_idx").on(t.issueId, t.id)],
);

// A piece of work on an item. Its priority and status are its own: an item can have several
// work orders at different stages, and finishing one says nothing about the others or the item.
export const workOrders = pgTable(
  "work_orders",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    issueId: uuid("issue_id").references(() => issues.id),
    // The assessment whose findings this work was raised from, if any.
    assessmentId: uuid("assessment_id"),
    title: text("title").notNull(),
    description: text("description"),
    priorityId: uuid("priority_id")
      .notNull()
      .references(() => refOptions.id),
    statusId: uuid("status_id")
      .notNull()
      .references(() => refOptions.id),
    ownerId: uuid("owner_id").references(() => users.id),
    dueDate: date("due_date"),
    holdReason: text("hold_reason"),
    requiresTest: boolean("requires_test").notNull().default(false),
    testResult: text("test_result"),
    outcome: text("outcome"),
    completionNote: text("completion_note"),
    completedBy: uuid("completed_by").references(() => users.id),
    completedAt: timestamp("completed_at", { withTimezone: true }),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    version: version(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
    updatedAt: updatedAt(),
  },
  (t) => [index("work_orders_item_idx").on(t.itemId, t.statusId, t.priorityId), index("work_orders_issue_idx").on(t.issueId)],
);

export const workOrderActions = pgTable(
  "work_order_actions",
  {
    workOrderId: uuid("work_order_id")
      .notNull()
      .references(() => workOrders.id),
    optionId: uuid("option_id")
      .notNull()
      .references(() => refOptions.id),
  },
  (t) => [primaryKey({ columns: [t.workOrderId, t.optionId] })],
);

export const workOrderEvents = pgTable(
  "work_order_events",
  {
    // The lab the item was in when this happened. Null only for events recorded before this was kept.
    labId: uuid("lab_id").references(() => labs.id),
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    workOrderId: uuid("work_order_id")
      .notNull()
      .references(() => workOrders.id),
    fromStatusId: uuid("from_status_id").references(() => refOptions.id),
    toStatusId: uuid("to_status_id")
      .notNull()
      .references(() => refOptions.id),
    note: text("note"),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    // The wall-clock moment the event was recorded, taken after the item was locked: the same clock item history uses.
    at: timestamp("at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index("work_order_events_order_idx").on(t.workOrderId, t.id)],
);

// One version of a checklist. Editing a checklist makes a new row with the next version number;
// weeks that used an earlier version keep pointing at it.
export const checklistTemplates = pgTable(
  "checklist_templates",
  {
    id: id(),
    name: text("name").notNull(),
    // null: applies to every lab that has no checklist of its own
    labId: uuid("lab_id").references(() => labs.id),
    version: integer("version").notNull(),
    // [{ key, text, required }]
    items: jsonb("items").notNull(),
    active: boolean("active").notNull().default(true),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
  },
  (t) => [index("checklist_templates_lab_idx").on(t.labId, t.active)],
);

export const checklistResponses = pgTable(
  "checklist_responses",
  {
    id: id(),
    inspectionId: uuid("inspection_id")
      .notNull()
      .references(() => inspections.id),
    templateId: uuid("template_id")
      .notNull()
      .references(() => checklistTemplates.id),
    itemKey: text("item_key").notNull(),
    result: text("result").notNull(),
    note: text("note"),
    issueId: uuid("issue_id").references(() => issues.id),
    checkedBy: uuid("checked_by")
      .notNull()
      .references(() => users.id),
    checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
    version: integer("version").notNull().default(1),
  },
  (t) => [uniqueIndex("checklist_responses_item_uq").on(t.inspectionId, t.itemKey), check("checklist_responses_result_ck", sql`${t.result} in ('pass','fail','na')`)],
);

// What a week's report said each time it was submitted. The snapshot is the report: it is never
// recalculated from live data, so later repairs, renames or edits cannot change an old report.
export const reportRevisions = pgTable(
  "report_revisions",
  {
    id: id(),
    inspectionId: uuid("inspection_id")
      .notNull()
      .references(() => inspections.id),
    revision: integer("revision").notNull(),
    snapshot: jsonb("snapshot").notNull(),
    submittedBy: uuid("submitted_by")
      .notNull()
      .references(() => users.id),
    submittedAt: timestamp("submitted_at", { withTimezone: true }).notNull().defaultNow(),
    decision: text("decision"),
    reviewerId: uuid("reviewer_id").references(() => users.id),
    reviewedAt: timestamp("reviewed_at", { withTimezone: true }),
    comment: text("comment"),
  },
  (t) => [uniqueIndex("report_revisions_uq").on(t.inspectionId, t.revision), check("report_revisions_decision_ck", sql`${t.decision} is null or ${t.decision} in ('approved','returned')`)],
);

// A dated assessment of an item: what was looked at, the condition found (per group of units), the
// findings and the recommendation. An assessment is never edited: an amendment is a new revision in the
// same chain, and the earlier revision is kept, marked as superseded.
export const assessments = pgTable(
  "assessments",
  {
    id: id(),
    // The first revision's id; every later revision of the same assessment carries it.
    chainId: uuid("chain_id").notNull(),
    number: integer("number").notNull(),
    revision: integer("revision").notNull().default(1),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    inspectionId: uuid("inspection_id").references(() => inspections.id),
    assessedAt: timestamp("assessed_at", { withTimezone: true }).notNull(),
    assessorId: uuid("assessor_id")
      .notNull()
      .references(() => users.id),
    scope: text("scope"),
    notes: text("notes"),
    recommendationId: uuid("recommendation_id").references(() => refOptions.id),
    // The labels of every chosen option as they read when this revision was saved.
    labels: jsonb("labels").notNull().default({}),
    amendReason: text("amend_reason"),
    // How many units the record held, and which pool revision it was, when this was assessed.
    assessedQuantity: integer("assessed_quantity"),
    poolRevision: integer("pool_revision"),
    supersededAt: timestamp("superseded_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("assessments_chain_revision_uq").on(t.chainId, t.revision),
    index("assessments_item_idx").on(t.itemId, t.assessedAt),
    check("assessments_revision_ck", sql`${t.revision} >= 1`),
  ],
);

export const assessmentGroups = pgTable(
  "assessment_groups",
  {
    id: id(),
    assessmentId: uuid("assessment_id")
      .notNull()
      .references(() => assessments.id),
    quantity: integer("quantity").notNull(),
    // Null means not recorded. Nothing is ever assumed to be working or in good condition.
    functionalConditionId: uuid("functional_condition_id").references(() => refOptions.id),
    physicalConditionId: uuid("physical_condition_id").references(() => refOptions.id),
    note: text("note"),
    sortOrder: integer("sort_order").notNull().default(0),
  },
  (t) => [index("assessment_groups_assessment_idx").on(t.assessmentId), check("assessment_groups_quantity_ck", sql`${t.quantity} >= 1`)],
);

// Required actions and issue types chosen in an assessment. For issue types, whether the evidence is suspected or confirmed.
export const assessmentFindings = pgTable(
  "assessment_findings",
  {
    assessmentId: uuid("assessment_id")
      .notNull()
      .references(() => assessments.id),
    optionId: uuid("option_id")
      .notNull()
      .references(() => refOptions.id),
    evidence: text("evidence"),
  },
  (t) => [primaryKey({ columns: [t.assessmentId, t.optionId] }), check("assessment_findings_evidence_ck", sql`${t.evidence} is null or ${t.evidence} in ('suspected','confirmed')`)],
);
// A request for an item. It reserves nothing: only a checkout takes units out of the available pool.
export const checkoutRequests = pgTable(
  "checkout_requests",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    quantity: integer("quantity").notNull(),
    fulfilledQuantity: integer("fulfilled_quantity").notNull().default(0),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id),
    purpose: text("purpose"),
    neededBy: date("needed_by"),
    status: text("status").notNull().default("pending"),
    closedBy: uuid("closed_by").references(() => users.id),
    closeNote: text("close_note"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("checkout_requests_item_idx").on(t.itemId, t.status),
    check("checkout_requests_status_ck", sql`${t.status} in ('pending','partly_fulfilled','fulfilled','cancelled')`),
    check("checkout_requests_quantity_ck", sql`${t.quantity} >= 1 and ${t.fulfilledQuantity} >= 0 and ${t.fulfilledQuantity} <= ${t.quantity}`),
  ],
);

// Units of an item in someone's hands. One row per handover; a group can have several at once, as long as
// together they never exceed what the record holds.
export const checkouts = pgTable(
  "checkouts",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    quantity: integer("quantity").notNull(),
    returnedQuantity: integer("returned_quantity").notNull().default(0),
    // Who has it: a person with an account, a named person without one (a student, a visitor), or a place.
    recipientKind: text("recipient_kind").notNull(),
    recipientUserId: uuid("recipient_user_id").references(() => users.id),
    // The recipient's name as it was at handover, so history still reads correctly after a rename.
    recipientName: text("recipient_name").notNull(),
    purpose: text("purpose"),
    dueDate: date("due_date"),
    checkedOutAt: timestamp("checked_out_at", { withTimezone: true }).notNull().defaultNow(),
    checkedOutBy: uuid("checked_out_by")
      .notNull()
      .references(() => users.id),
    status: text("status").notNull().default("active"),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    requestId: uuid("request_id").references(() => checkoutRequests.id),
    acceptance: text("acceptance").notNull().default("not_required"),
    acceptanceAt: timestamp("acceptance_at", { withTimezone: true }),
    acceptanceNote: text("acceptance_note"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("checkouts_item_idx").on(t.itemId, t.status),
    index("checkouts_recipient_idx").on(t.recipientUserId, t.status),
    check("checkouts_status_ck", sql`${t.status} in ('active','returned')`),
    check("checkouts_kind_ck", sql`${t.recipientKind} in ('user','person','location')`),
    check("checkouts_user_ck", sql`(${t.recipientKind} = 'user') = (${t.recipientUserId} is not null)`),
    check("checkouts_acceptance_ck", sql`${t.acceptance} in ('not_required','pending','accepted','declined','cancelled')`),
    check("checkouts_quantity_ck", sql`${t.quantity} >= 1 and ${t.returnedQuantity} >= 0 and ${t.returnedQuantity} <= ${t.quantity}`),
  ],
);

// Each time units come back. Append-only: the former holder and what came back are never rewritten.
export const checkoutReturns = pgTable(
  "checkout_returns",
  {
    id: id(),
    checkoutId: uuid("checkout_id")
      .notNull()
      .references(() => checkouts.id),
    quantity: integer("quantity").notNull(),
    returnedAt: timestamp("returned_at", { withTimezone: true }).notNull().defaultNow(),
    receivedBy: uuid("received_by")
      .notNull()
      .references(() => users.id),
    note: text("note"),
    // 'return' for an ordinary return, 'declined' when the recipient refused the handover, 'recovery' for an administrator's correction.
    reason: text("reason").notNull().default("return"),
  },
  (t) => [index("checkout_returns_checkout_idx").on(t.checkoutId), check("checkout_returns_quantity_ck", sql`${t.quantity} >= 1`), check("checkout_returns_reason_ck", sql`${t.reason} in ('return','declined','recovery','lost')`)],
);
// Where each item was, how many units it held and whether it was in service, over time. A row is the
// state from valid_from until valid_to (null = still the case). Kept by a database trigger on items, so
// every change, whatever made it, is recorded in the same transaction.
export const itemStateHistory = pgTable(
  "item_state_history",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    itemId: uuid("item_id")
      .notNull()
      .references(() => items.id),
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    quantity: integer("quantity").notNull(),
    lifecycle: text("lifecycle").notNull(),
    archived: boolean("archived").notNull(),
    kind: text("kind").notNull(),
    tracking: text("tracking").notNull(),
    validFrom: timestamp("valid_from", { withTimezone: true }).notNull(),
    validTo: timestamp("valid_to", { withTimezone: true }),
    // True for the single row created for an item that existed before history was kept: its state before
    // that moment is not known, only assumed to be what it was then.
    assumed: boolean("assumed").notNull().default(false),
    // When this row was written. For an assumed row that is later than valid_from, which is how a report can
    // tell that a date falls in the part that was assumed rather than recorded.
    recordedAt: timestamp("recorded_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("item_state_history_item_idx").on(t.itemId, t.validFrom), index("item_state_history_lab_idx").on(t.labId, t.validFrom)],
);
// A software licence or entitlement held for a lab. The number of seats is what was bought; seats in
// use are the rows of licence_seats that have not been released.
export const licences = pgTable(
  "licences",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    name: text("name").notNull(),
    publisher: text("publisher"),
    // The product key or activation code. Never included in lists; read only through an audited request.
    licenceKey: text("licence_key"),
    seats: integer("seats").notNull(),
    startDate: date("start_date"),
    expiryDate: date("expiry_date"),
    purchaseReference: text("purchase_reference"),
    // Money is kept in the smallest unit of its currency (sen, cents) so sums are exact.
    costMinor: bigint("cost_minor", { mode: "number" }),
    currency: text("currency"),
    notes: text("notes"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    version: version(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("licences_lab_idx").on(t.labId),
    check("licences_seats_ck", sql`${t.seats} >= 1`),
    check("licences_dates_ck", sql`${t.expiryDate} is null or ${t.startDate} is null or ${t.expiryDate} >= ${t.startDate}`),
    check("licences_cost_ck", sql`(${t.costMinor} is null) = (${t.currency} is null) and (${t.costMinor} is null or ${t.costMinor} >= 0)`),
  ],
);

// The classification of a licence: one choice per facet, except programme tags, which can be several.
export const licenceFacets = pgTable(
  "licence_facets",
  {
    licenceId: uuid("licence_id")
      .notNull()
      .references(() => licences.id),
    optionId: uuid("option_id")
      .notNull()
      .references(() => refOptions.id),
  },
  (t) => [primaryKey({ columns: [t.licenceId, t.optionId] })],
);

// One seat of a licence given to a person or installed on a piece of equipment. Releasing a seat closes
// the row; it is never deleted, so who had a seat and when stays on record.
export const licenceSeats = pgTable(
  "licence_seats",
  {
    id: id(),
    licenceId: uuid("licence_id")
      .notNull()
      .references(() => licences.id),
    holderKind: text("holder_kind").notNull(),
    userId: uuid("user_id").references(() => users.id),
    itemId: uuid("item_id").references(() => items.id),
    // The holder's name as it was when the seat was given.
    holderName: text("holder_name").notNull(),
    note: text("note"),
    assignedAt: timestamp("assigned_at", { withTimezone: true }).notNull().defaultNow(),
    assignedBy: uuid("assigned_by")
      .notNull()
      .references(() => users.id),
    releasedAt: timestamp("released_at", { withTimezone: true }),
    releasedBy: uuid("released_by").references(() => users.id),
    releaseNote: text("release_note"),
  },
  (t) => [
    index("licence_seats_licence_idx").on(t.licenceId, t.releasedAt),
    index("licence_seats_item_idx").on(t.itemId),
    check("licence_seats_kind_ck", sql`${t.holderKind} in ('user','person','item')`),
    check("licence_seats_holder_ck", sql`(${t.holderKind} = 'user') = (${t.userId} is not null) and (${t.holderKind} = 'item') = (${t.itemId} is not null)`),
  ],
);
// A request to buy something for a lab: a part for a repair, more of a supply, new equipment.
// Asking, deciding, ordering and receiving are separate steps by (usually) different people, and each is kept.
export const purchaseRequests = pgTable(
  "purchase_requests",
  {
    id: id(),
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    description: text("description").notNull(),
    // The supply record that deliveries are added to, when the request is for more of an existing supply.
    itemId: uuid("item_id").references(() => items.id),
    quantity: integer("quantity").notNull(),
    unit: text("unit"),
    reason: text("reason"),
    issueId: uuid("issue_id").references(() => issues.id),
    workOrderId: uuid("work_order_id").references(() => workOrders.id),
    neededBy: date("needed_by"),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id),
    status: text("status").notNull().default("requested"),
    approvedQuantity: integer("approved_quantity"),
    decidedBy: uuid("decided_by").references(() => users.id),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    decisionNote: text("decision_note"),
    ownerId: uuid("owner_id").references(() => users.id),
    supplier: text("supplier"),
    orderReference: text("order_reference"),
    orderedAt: timestamp("ordered_at", { withTimezone: true }),
    expectedDate: date("expected_date"),
    // Price of one unit, in the smallest unit of the currency, as agreed when it was ordered.
    unitCostMinor: bigint("unit_cost_minor", { mode: "number" }),
    currency: text("currency"),
    receivedQuantity: integer("received_quantity").notNull().default(0),
    closeNote: text("close_note"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [
    index("purchase_requests_lab_idx").on(t.labId, t.status),
    check("purchase_requests_status_ck", sql`${t.status} in ('requested','approved','rejected','ordered','partly_received','received','cancelled')`),
    check("purchase_requests_quantity_ck", sql`${t.quantity} >= 1 and ${t.receivedQuantity} >= 0 and (${t.approvedQuantity} is null or (${t.approvedQuantity} >= 1 and ${t.approvedQuantity} <= ${t.quantity} and ${t.receivedQuantity} <= ${t.approvedQuantity}))`),
    check("purchase_requests_cost_ck", sql`(${t.unitCostMinor} is null) = (${t.currency} is null) and (${t.unitCostMinor} is null or ${t.unitCostMinor} >= 0)`),
  ],
);

// Each delivery against a purchase request. Append-only: a later delivery or a later price never rewrites an earlier receipt.
export const purchaseReceipts = pgTable(
  "purchase_receipts",
  {
    id: id(),
    requestId: uuid("request_id")
      .notNull()
      .references(() => purchaseRequests.id),
    quantity: integer("quantity").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    receivedBy: uuid("received_by")
      .notNull()
      .references(() => users.id),
    note: text("note"),
    // True when the delivery was added to a supply's stock by this receipt.
    addedToStock: boolean("added_to_stock").notNull().default(false),
  },
  (t) => [index("purchase_receipts_request_idx").on(t.requestId), check("purchase_receipts_quantity_ck", sql`${t.quantity} >= 1`)],
);
// A message for one person about something that concerns them. The row is written in the same transaction
// as the change it reports, so a notification exists if and only if the change was saved.
export const notifications = pgTable(
  "notifications",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    kind: text("kind").notNull(),
    title: text("title").notNull(),
    href: text("href").notNull(),
    // One notification per event per person, however often the save that caused it is retried.
    dedupeKey: text("dedupe_key").notNull(),
    readAt: timestamp("read_at", { withTimezone: true }),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("notifications_dedupe_uq").on(t.userId, t.dedupeKey), index("notifications_user_idx").on(t.userId, t.readAt, t.createdAt)],
);
// Settings an administrator can change. One row per setting; a missing row means the built-in default.
export const settings = pgTable("settings", {
  key: text("key").primaryKey(),
  value: jsonb("value").notNull(),
  updatedBy: uuid("updated_by").references(() => users.id),
  updatedAt: updatedAt(),
});
// A person's saved combination of filters, sort order and visible columns for a list screen.
export const savedViews = pgTable(
  "saved_views",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    screen: text("screen").notNull(),
    name: text("name").notNull(),
    // The filters as the address bar holds them, and the hidden columns.
    query: text("query").notNull(),
    hiddenColumns: jsonb("hidden_columns").notNull().default([]),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [uniqueIndex("saved_views_name_uq").on(t.userId, t.screen, sql`lower(${t.name})`)],
);
// A place inside a lab where things are kept: a room, a store room, a cabinet in a room.
export const places = pgTable(
  "places",
  {
    id: id(),
    labId: uuid("lab_id")
      .notNull()
      .references(() => labs.id),
    name: text("name").notNull(),
    typeId: uuid("type_id").references(() => refOptions.id),
    // The place this one is inside (a cabinet inside a store room).
    parentId: uuid("parent_id"),
    version: version(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("places_lab_idx").on(t.labId)],
);

// An extra field recorded for every item of a product type, a product category or a product group.
export const customFields = pgTable(
  "custom_fields",
  {
    id: id(),
    // The product type, category or group it applies to; it applies to everything classified beneath that.
    scopeId: uuid("scope_id")
      .notNull()
      .references(() => refOptions.id),
    label: text("label").notNull(),
    kind: text("kind").notNull(),
    // For a choice field: the allowed answers, in order.
    choices: jsonb("choices"),
    required: boolean("required").notNull().default(false),
    sortOrder: integer("sort_order").notNull().default(0),
    version: version(),
    archivedAt: archivedAt(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
  },
  (t) => [index("custom_fields_scope_idx").on(t.scopeId), check("custom_fields_kind_ck", sql`${t.kind} in ('text','number','date','yes_no','choice')`)],
);

// A file kept by the host (a photo of damage, an imported workbook, a finished export). The bytes are on disk under their SHA-256.
export const files = pgTable("files", {
  id: id(),
  sha256: text("sha256").notNull(),
  name: text("name").notNull(),
  mime: text("mime").notNull(),
  size: integer("size").notNull(),
  // What it was uploaded or produced for: 'assessment', 'import' or 'export'.
  purpose: text("purpose").notNull(),
  labId: uuid("lab_id").references(() => labs.id),
  createdBy: uuid("created_by")
    .notNull()
    .references(() => users.id),
  createdAt: createdAt(),
});

// Evidence attached to an assessment. It belongs to the assessment's chain, so it stays with every later revision.
export const assessmentAttachments = pgTable(
  "assessment_attachments",
  {
    id: id(),
    chainId: uuid("chain_id").notNull(),
    // The revision that was current when it was added.
    assessmentId: uuid("assessment_id")
      .notNull()
      .references(() => assessments.id),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id),
    caption: text("caption"),
    addedBy: uuid("added_by")
      .notNull()
      .references(() => users.id),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
    // Taking an attachment off an assessment hides it; the file and the record of it are kept.
    removedAt: timestamp("removed_at", { withTimezone: true }),
    removedBy: uuid("removed_by").references(() => users.id),
    removeReason: text("remove_reason"),
  },
  (t) => [index("assessment_attachments_chain_idx").on(t.chainId)],
);

// Long work done by the host away from the request that asked for it: an import, a large export.
export const jobs = pgTable(
  "jobs",
  {
    id: id(),
    kind: text("kind").notNull(),
    status: text("status").notNull().default("queued"),
    labId: uuid("lab_id").references(() => labs.id),
    // What was asked for. Never changes.
    payload: jsonb("payload").notNull(),
    // How far it has got. A job that is interrupted carries on from here.
    done: integer("done").notNull().default(0),
    total: integer("total"),
    state: jsonb("state"),
    message: text("message"),
    result: jsonb("result"),
    error: text("error"),
    fileId: uuid("file_id").references(() => files.id),
    cancelRequested: boolean("cancel_requested").notNull().default(false),
    // Given afresh each time a worker takes the job. Only the holder of the current one may write to the job.
    claimToken: uuid("claim_token"),
    createdBy: uuid("created_by")
      .notNull()
      .references(() => users.id),
    createdAt: createdAt(),
    startedAt: timestamp("started_at", { withTimezone: true }),
    heartbeatAt: timestamp("heartbeat_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (t) => [index("jobs_status_idx").on(t.status, t.createdAt), index("jobs_owner_idx").on(t.createdBy, t.createdAt), check("jobs_status_ck", sql`${t.status} in ('queued','running','done','failed','cancelled')`)],
);

// ---- tickets ----------------------------------------------------------------
// A request for help: about an asset, or about anything else. A ticket is the conversation and the triage;
// it never stands in for an issue or a work order, and closing one changes nothing on an asset.
export const tickets = pgTable(
  "tickets",
  {
    id: id(),
    // Shown as TKT-000123. Given by this database when the ticket is saved.
    number: integer("number").notNull().generatedAlwaysAsIdentity(),
    subject: text("subject").notNull(),
    description: text("description").notNull(),
    requesterId: uuid("requester_id")
      .notNull()
      .references(() => users.id),
    // The person it was raised for, when someone at the desk entered it on their behalf.
    contactName: text("contact_name"),
    categoryId: uuid("category_id")
      .notNull()
      .references(() => refOptions.id),
    priorityId: uuid("priority_id")
      .notNull()
      .references(() => refOptions.id),
    status: text("status").notNull().default("new"),
    assigneeId: uuid("assignee_id").references(() => users.id),
    // Both optional: a request must work when nothing has been registered. An asset's ticket takes the asset's site.
    labId: uuid("lab_id").references(() => labs.id),
    itemId: uuid("item_id").references(() => items.id),
    dueDate: date("due_date"),
    waitingReason: text("waiting_reason"),
    resolution: text("resolution"),
    closedReason: text("closed_reason"),
    version: version(),
    createdAt: createdAt(),
    updatedAt: updatedAt(),
    resolvedAt: timestamp("resolved_at", { withTimezone: true }),
    closedAt: timestamp("closed_at", { withTimezone: true }),
    // The moment of the last reply, note or change: what the queues are ordered by.
    lastActivityAt: timestamp("last_activity_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex("tickets_number_uq").on(t.number),
    index("tickets_requester_idx").on(t.requesterId, t.lastActivityAt),
    index("tickets_queue_idx").on(t.status, t.lastActivityAt),
    index("tickets_assignee_idx").on(t.assigneeId, t.status),
    index("tickets_lab_idx").on(t.labId, t.status),
    index("tickets_item_idx").on(t.itemId),
    index("tickets_due_idx").on(t.dueDate),
    check("tickets_status_ck", sql`${t.status} in ('new','triaged','in_progress','waiting','resolved','closed')`),
  ],
);

// What was said on a ticket. A reply is for the requester; an internal note is for support staff only.
// Nothing here is ever edited or removed.
export const ticketComments = pgTable(
  "ticket_comments",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    authorId: uuid("author_id")
      .notNull()
      .references(() => users.id),
    body: text("body").notNull(),
    internal: boolean("internal").notNull().default(false),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index("ticket_comments_ticket_idx").on(t.ticketId, t.createdAt, t.id)],
);

// A file on a ticket. It is as visible as what it came with: a file on an internal note is internal.
export const ticketAttachments = pgTable(
  "ticket_attachments",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    commentId: uuid("comment_id").references(() => ticketComments.id),
    fileId: uuid("file_id")
      .notNull()
      .references(() => files.id),
    internal: boolean("internal").notNull().default(false),
    addedBy: uuid("added_by")
      .notNull()
      .references(() => users.id),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index("ticket_attachments_ticket_idx").on(t.ticketId, t.addedAt), index("ticket_attachments_file_idx").on(t.fileId)],
);

// The asset problems and the work a ticket is connected to. Several work orders may belong to one ticket.
export const ticketLinks = pgTable(
  "ticket_links",
  {
    id: id(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    issueId: uuid("issue_id").references(() => issues.id),
    workOrderId: uuid("work_order_id").references(() => workOrders.id),
    addedBy: uuid("added_by")
      .notNull()
      .references(() => users.id),
    addedAt: timestamp("added_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index("ticket_links_ticket_idx").on(t.ticketId),
    index("ticket_links_issue_idx").on(t.issueId),
    index("ticket_links_work_idx").on(t.workOrderId),
    check("ticket_links_one_ck", sql`(${t.issueId} is null) <> (${t.workOrderId} is null)`),
  ],
);

// Everything that happened to a ticket, in order. Kept apart from an asset's own history.
export const ticketEvents = pgTable(
  "ticket_events",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    ticketId: uuid("ticket_id")
      .notNull()
      .references(() => tickets.id),
    kind: text("kind").notNull(),
    detail: jsonb("detail"),
    note: text("note"),
    // An event only support staff may see (an internal note was added, for example).
    internal: boolean("internal").notNull().default(false),
    actorId: uuid("actor_id")
      .notNull()
      .references(() => users.id),
    at: timestamp("at", { withTimezone: true }).notNull().default(sql`clock_timestamp()`),
  },
  (t) => [index("ticket_events_ticket_idx").on(t.ticketId, t.id)],
);

// Messages waiting to be sent by email from a shared (cloud) workspace. Written after the change they report,
// once per event and person. A local workspace never writes here.
export const emailOutbox = pgTable(
  "email_outbox",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    eventKey: text("event_key").notNull(),
    subject: text("subject").notNull(),
    body: text("body").notNull(),
    href: text("href").notNull(),
    status: text("status").notNull().default("queued"),
    attempts: integer("attempts").notNull().default(0),
    lastError: text("last_error"),
    createdAt: createdAt(),
    sentAt: timestamp("sent_at", { withTimezone: true }),
  },
  (t) => [
    uniqueIndex("email_outbox_event_uq").on(t.userId, t.eventKey),
    index("email_outbox_status_idx").on(t.status, t.createdAt),
    check("email_outbox_status_ck", sql`${t.status} in ('queued','sent','failed')`),
  ],
);

// ---- devices of a shared workspace -------------------------------------------
// A Windows copy of AssetFlow that has been paired with one staff member. It signs in with its own token,
// never with the person's password, and can be switched off without touching the person's account.
export const devices = pgTable(
  "devices",
  {
    id: id(),
    userId: uuid("user_id")
      .notNull()
      .references(() => users.id),
    name: text("name").notNull(),
    tokenHash: text("token_hash").notNull(),
    pairedAt: timestamp("paired_at", { withTimezone: true }).notNull().defaultNow(),
    lastSeenAt: timestamp("last_seen_at", { withTimezone: true }),
    // Until when the device may go on working offline. Moved forward each time it reaches the workspace.
    leaseUntil: timestamp("lease_until", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    revokedBy: uuid("revoked_by").references(() => users.id),
  },
  (t) => [uniqueIndex("devices_token_uq").on(t.tokenHash), index("devices_user_idx").on(t.userId, t.revokedAt)],
);

// A pairing in progress: the device shows a short code, the person approves it in a browser where they are
// signed in, and the device then collects its token once. Codes expire after a few minutes.
export const devicePairings = pgTable(
  "device_pairings",
  {
    id: id(),
    codeHash: text("code_hash").notNull(),
    deviceName: text("device_name").notNull(),
    createdAt: createdAt(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    approvedBy: uuid("approved_by").references(() => users.id),
    approvedAt: timestamp("approved_at", { withTimezone: true }),
    deviceId: uuid("device_id").references(() => devices.id),
    claimedAt: timestamp("claimed_at", { withTimezone: true }),
  },
  (t) => [uniqueIndex("device_pairings_code_uq").on(t.codeHash), index("device_pairings_expiry_idx").on(t.expiresAt)],
);