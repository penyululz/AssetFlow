/** What an edition may add to the server. Community adds nothing; the other editions keep their part outside this source. */
import type { SQL } from "drizzle-orm";
import type { Permission } from "@/lib/domain/permissions";
import type { Actor } from "./auth";
import type { Db, Tx } from "./db";
import type { AppError } from "./errors";
import type { FileRow } from "./files";
import type { Principal } from "./principal";
import type { Handler } from "./save-handler";

type Data = Record<string, unknown>;
export type JobAccess = { kind: string; lab_id: string | null; payload: unknown };
export type LoanRequest = { requestId: string | null; requestVersion: number | null; recipientKind: string; recipientUserId: string | null; dueDate: string | null };
export type ReadContext = { db: Db; actor: Actor; principal: Principal; labs: (permission: Permission) => "all" | string[]; request: Request };

/** The extra rules for a save made by someone other than the local operator. */
export type SharedSaves = {
  /** Before the request is read. */
  precheck(action: string, payload: unknown): void;
  /** First inside the transaction. */
  begin(tx: Tx, principal: Principal, action: string): Promise<void>;
  allowed(tx: Tx, principal: Principal, handler: Handler<unknown>, input: unknown): Promise<void>;
  /** After the permission, before the change: the person must have reviewed what is there now. */
  reviewed(tx: Tx, principal: Principal, action: string, input: unknown, payload: unknown): Promise<void>;
  /** Whether a repeat of this save is authorised by `replay` alone. */
  replaysItself(action: string): boolean;
  replay(tx: Tx, principal: Principal, action: string, input: unknown, result: Data): Promise<Data>;
  /** What this person may see of the result. */
  reply(action: string, data: Data, actor: Actor): Data;
  /** After the change, in its transaction: tell the people it concerns. */
  deliver(tx: Tx, action: string): Promise<void>;
  /** The refusal this person may see. */
  refusal(action: string, error: AppError): AppError;
};

export type ServerEdition = {
  /** Why the server must not start with this database, or null. */
  startupProblem(db: Db): Promise<string | null>;
  /** Refuses unless this database is a workspace for one person on one computer. */
  requireStandalone(db: Db): Promise<void>;
  /** Whether several people share this database, each with their own sign-in. */
  sharedWorkspace(tx: Tx): Promise<boolean>;
  /** Extra saves, or replacements for the ones here. Asked for only when a save arrives. */
  handlers(): Record<string, Handler<unknown>>;
  readonly saves: SharedSaves | null;
  /** Refuses a save before it is read further. */
  checkSave(principal: Principal, body: Data): void;
  /** Another answer to a read, or undefined to answer as a standalone desktop does. */
  read(name: "home" | "notifications" | "changes" | "settings" | "period-report", context: ReadContext): Promise<unknown>;
  checkUpload(principal: Principal, purpose: string, labId: string | null): void;
  /** The stored file, after checking that this person may open it. */
  openFile(tx: Tx, context: ReadContext, id: string): Promise<FileRow>;
  /** Refuses before anything is looked up. */
  checkFileAccess(context: ReadContext): void;
  checkReportExport(db: Db, principal: Principal, inspectionId: string): Promise<void>;
  linkedRequests(db: Db, principal: Principal, labId: string, orderId: string): Promise<unknown[] | undefined>;
  /** The name of the person a reservation is for, once checked. */
  reservedRecipient(tx: Tx, actor: Actor, item: { id: string; lab_id: string }, input: LoanRequest): Promise<string>;
  readonly jobs: {
    /** Which background work this person may see, or null for all of it. */
    visible(tx: Tx, actor: Actor): Promise<{ where: SQL; allows: (job: JobAccess) => boolean } | null>;
    /** Refuses when the author can no longer do the work. */
    recheck(tx: Tx, job: JobAccess & { created_by: string }): Promise<void>;
  };
  maintenance: {
    /** Whether this process may run the schedules now. */
    turn(db: Db, holder: string): Promise<boolean>;
    principal(db: Db): Promise<Principal | null>;
  };
};
