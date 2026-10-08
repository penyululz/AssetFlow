/**
 * The starting work-order status map (combined brief, Appendix D), keyed by the permanent keys of
 * the seeded statuses. Completed and Cancelled are terminal: leaving them is the separate,
 * reasoned Reopen action, never an ordinary status change.
 */
const S = (name: string) => `work_status.${name}`;

export const TRANSITIONS: Record<string, string[]> = {
  [S("pending")]: [S("in_progress"), S("waiting_for_parts"), S("waiting_for_approval"), S("under_testing"), S("on_hold"), S("cancelled")],
  [S("in_progress")]: [S("waiting_for_parts"), S("waiting_for_approval"), S("under_testing"), S("completed"), S("on_hold"), S("cancelled")],
  [S("waiting_for_parts")]: [S("in_progress"), S("under_testing"), S("waiting_for_approval"), S("on_hold"), S("cancelled")],
  [S("waiting_for_approval")]: [S("in_progress"), S("waiting_for_parts"), S("under_testing"), S("on_hold"), S("cancelled")],
  [S("under_testing")]: [S("in_progress"), S("waiting_for_parts"), S("waiting_for_approval"), S("completed"), S("on_hold"), S("cancelled")],
  [S("on_hold")]: [S("pending"), S("in_progress"), S("waiting_for_parts"), S("waiting_for_approval"), S("under_testing"), S("cancelled")],
};

/** Where an explicit Reopen takes a finished order. */
export const REOPEN_TO: Record<string, string> = { [S("completed")]: S("in_progress"), [S("cancelled")]: S("pending") };

export const TERMINAL = [S("completed"), S("cancelled")];
/** Statuses that are only valid with a recorded reason or dependency. */
export const NEEDS_REASON = [S("waiting_for_parts"), S("waiting_for_approval"), S("on_hold"), S("cancelled")];
export const COMPLETED = S("completed");
export const PENDING = S("pending");