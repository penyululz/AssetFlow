import { validation } from "@/lib/server/errors";
import { storeFile, type Purpose } from "@/lib/server/files";
import { route } from "@/lib/server/http";
import { requireLabRead } from "@/lib/server/inventory";

/**
 * POST /api/files (multipart: file, purpose, lab) : keeps a file on the host and returns its ID.
 * Keeping a file changes no record. It becomes evidence, or an import, only through a later save that names it.
 */
export async function POST(request: Request) {
  return route(request, async ({ db, actor }) => {
    const form = await request.formData().catch(() => null);
    const file = form?.get("file");
    const purpose = form?.get("purpose");
    const lab = form?.get("lab");
    if (!(file instanceof File)) throw validation([{ path: "file", message: "Choose a file." }]);
    if (purpose !== "assessment" && purpose !== "import") throw validation([{ path: "purpose", message: "Say what the file is for." }]);
    if (purpose === "import" && actor.role !== "administrator") throw validation([{ path: "file", message: "Only an administrator can import a workbook." }]);
    const labId = typeof lab === "string" && /^[0-9a-f-]{36}$/i.test(lab) ? lab : null;
    if (labId) await requireLabRead(db, actor, labId);
    // The size is checked before the whole upload is read into memory.
    if (file.size > 20 * 1024 * 1024) throw validation([{ path: "file", message: "That file is too large." }]);
    const stored = await storeFile(db, actor, { name: file.name, bytes: Buffer.from(await file.arrayBuffer()), purpose: purpose as Purpose, labId });
    return { file: stored };
  });
}
