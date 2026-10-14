import { NextResponse } from "next/server";
import { fileBytes, requireFileRead } from "@/lib/server/files";
import { memberRoute } from "@/lib/server/http";

/** GET /api/files/:id : the file, after checking that this person may see what it belongs to. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }) {
  return memberRoute(request, async ({ db, actor }) => {
    const file = await requireFileRead(db, actor, (await params).id);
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
