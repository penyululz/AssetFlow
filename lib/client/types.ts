// Shapes the browser receives. Type-only imports keep server code out of the client bundle.
export type { Actor, Role } from "@/lib/server/auth";
export type { LabRef } from "@/lib/server/access";
export type { ItemRow, InventoryPage, ItemDetail, Duplicate, Sort } from "@/lib/server/inventory";
export type { LabRow } from "@/lib/server/labs";
export type { HomeSummary } from "@/lib/server/home";
export type { UserRow } from "@/lib/server/users";
export type { ChangePage } from "@/lib/server/changes";
export type { Kind } from "@/lib/domain/tags";
export type { TransferOrder, TransferLine } from "@/lib/server/transfers";
export type { Movement } from "@/lib/server/stock";
export type { WeekView, WeekRow, ObservedGroup, Presence, Condition } from "@/lib/server/inspections";
export type { RefOption, RefField } from "@/lib/server/reference";
export type { Issue as TrackedIssue, WorkOrder, IssueSummary } from "@/lib/server/issues";
export type { WeekReport, RevisionMeta, ChecklistItem, ChecklistAnswer, Gap } from "@/lib/server/reports";
export type { ActivityLine } from "@/lib/server/asof";
export type { Assessment, AssessmentGroup } from "@/lib/server/assessments";
export type { Checkout, CheckoutRequest } from "@/lib/server/checkouts";
export type { PeriodReport, PeriodWeek } from "@/lib/server/period";
