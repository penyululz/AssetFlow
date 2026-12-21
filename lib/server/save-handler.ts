import type { Permission } from "@/lib/domain/permissions";
import type { Actor } from "./auth";
import type { Tx } from "./db";
import type { Principal } from "./principal";

export type Handler<I> = {
  parse: (payload: unknown) => I;
  run: (tx: Tx, actor: Actor, input: I, hosted: boolean) => Promise<Record<string, unknown>>;
  /**
   * "repeatable read" makes every statement of the write see one and the same committed state of the
   * database. Used where a write reads many tables and stores what it read (submitting a report).
   */
  isolation?: "repeatable read";
  /**
   * What the save needs in a hosted workspace (spec 5.2). A save without it is refused there; the standalone operator
   * holds every site permission, so standalone is unchanged. "session": anyone signed in; `check` narrows it.
   */
  permission?: Permission | "session";
  /**
   * The site the save touches, read inside the save's transaction. It locks the record it reads, so the permission is
   * checked against the grants as they are once the record is held. Null for a save that touches no single site.
   */
  site?: (tx: Tx, input: I) => Promise<string | null>;
  /** The save always belongs to one site, whatever its permission says. */
  oneSite?: true;
  /** Further rules about who may do this, such as not approving one's own request. Runs after the permission. */
  check?: (tx: Tx, principal: Principal, input: I) => Promise<void>;
  /** Result fields shown once and never kept: they are left out of the stored result, so a replay does not repeat them. */
  conceal?: string[];
};
export const define = <I>(handler: Handler<I>) => handler as Handler<unknown>;
