import "@/lib/server/job-kinds";
import { edition } from "@/lib/edition/server";
import { NextResponse } from "next/server";
import {isUuid} from "@/lib/server/query-helpers";
import {notFound} from "@/lib/server/errors";
import {snapshot} from "@/lib/server/db";
import { fileBytes } from "@/lib/server/files";
import { route } from "@/lib/server/http";

/** GET /api/files/:id : the file, after checking that this person may see what it belongs to. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return route(request, "session", async (context) => {
    const {id}=await params;
    edition.checkFileAccess(context);
    if(!isUuid(id)) throw notFound("File unavailable.");
    const file=await snapshot(context.db,tx=>edition.openFile(tx,context,id));
    const bytes = await fileBytes(file);
    const inline = file.mime.startsWith("image/") && new URL(request.url).searchParams.get("view") === "1";
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        "Content-Type": file.mime,
        "Content-Disposition": `${inline ? "inline" : "attachment"}; filename="${file.name.replace(/[^A-Za-z0-9._ -]/g, "_")}"`,
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, no-store",
      },
    });
  });
}
