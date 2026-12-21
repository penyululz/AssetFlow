/**
 * The Community side of the server: one workspace, on one computer, for whoever uses it. An edition with a shared
 * workspace replaces this file.
 */
import type { ServerEdition } from "@/lib/server/edition-types";
import { forbidden } from "@/lib/server/errors";
import { requireFileRead } from "@/lib/server/files";
import { localWorkspaceActor } from "@/lib/server/local-workspace";
import { localPrincipal } from "@/lib/server/principal";

export const edition: ServerEdition = {
  startupProblem: async () => null,
  requireStandalone: async () => undefined,
  sharedWorkspace: async () => false,
  handlers: () => ({}),
  saves: null,
  checkSave: () => undefined,
  read: async () => undefined,
  checkUpload(_principal, purpose) {
    if (purpose === "fault") throw forbidden("Fault requests are not part of this edition.", "NOT_ALLOWED");
  },
  openFile: (tx, { actor }, id) => requireFileRead(tx, actor, id),
  checkFileAccess: () => undefined,
  checkReportExport: async () => undefined,
  linkedRequests: async () => undefined,
  reservedRecipient: async () => {
    throw forbidden("Use the reserved recipient.", "NOT_ALLOWED");
  },
  jobs: { visible: async () => null, recheck: async () => undefined },
  maintenance: { turn: async () => true, principal: async (db) => localPrincipal(await localWorkspaceActor(db)) },
};
