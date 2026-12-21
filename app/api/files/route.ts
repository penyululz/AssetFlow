import { edition } from "@/lib/edition/server";
import { validation } from "@/lib/server/errors";
import { storeFile, type Purpose } from "@/lib/server/files";
import { readLimitedMultipart, route } from "@/lib/server/http";

const MB = 1024 * 1024;

/**
 * POST /api/files (multipart: file, purpose, lab) : keeps a file on the host and returns its ID.
 * Keeping a file changes no record. It becomes evidence, or an import, only through a later save that names it.
 */
export async function POST(request: Request) {
  return route(request, "session", async ({ db, actor,principal }) => {
    // The body is bounded while it is being read, before anything is parsed: a size check afterwards would be too late.
    const form = await readLimitedMultipart(request, { maxBodyBytes: 21 * MB, maxFileBytes: 20 * MB, maxFiles: 1, maxFields: 3, maxFieldBytes: 1024 });
    const file = form.get("file");
    const purpose = form.get("purpose");
    const lab = form.get("lab");
    if (!(file instanceof File)) throw validation([{ path: "file", message: "Choose a file." }]);
    if (purpose !== "fault" && purpose !== "assessment" && purpose !== "import" && purpose !== "item") throw validation([{ path: "purpose", message: "Say what the file is for." }]);
    const labId = typeof lab === "string" && /^[0-9a-f-]{36}$/i.test(lab) ? lab : null;
    edition.checkUpload(principal, purpose, labId);
    const stored = await storeFile(db, actor, { name: file.name, bytes: Buffer.from(await file.arrayBuffer()), purpose: purpose as Purpose, labId });
    return { file: stored };
  });
}
