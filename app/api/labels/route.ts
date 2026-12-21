import { NextResponse } from "next/server";
import { todayIn } from "@/lib/domain/weeks";
import type { Actor } from "@/lib/server/auth";
import type { Db } from "@/lib/server/db";
import { validation } from "@/lib/server/errors";
import { readJson, route } from "@/lib/server/http";
import { labelData, labelsPdf, parseStart } from "@/lib/server/assets/labels";

type Source = Parameters<typeof labelData>[2];

async function sheets(db: Db, actor: Actor, source: Source | null, start: number, allowed:Parameters<typeof labelData>[3]) {
  if (!source) throw validation([{ path: "ids", message: "Choose the items to label." }]);
  const { labels } = await labelData(db, actor, source,allowed);
  if (labels.length === 0) throw validation([{ path: "ids", message: "There are no items to label. Archived items are not labelled." }]);
  const body = await labelsPdf(labels, start);
  return new NextResponse(new Uint8Array(body), {
    headers: {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="labels-${todayIn()}.pdf"`,
      "Cache-Control": "no-store",
    },
  });
}

/**
 * GET /api/labels?ids=a,b,c | place=<id> | item=<id>, with start=1..24 (the first slot of the first sheet).
 * The sheets are built on request and nothing is stored.
 */
export async function GET(request: Request) {
  return route(request, {permission:"inventory.view"}, async ({ db, actor, labs }) => {
    const query = new URL(request.url).searchParams;
    const start = parseStart(query.get("start"));
    const ids = query.get("ids");
    const place = query.get("place");
    const item = query.get("item");
    return sheets(db, actor, ids !== null ? { ids: ids.split(",").map((id) => id.trim()).filter(Boolean) } : place ? { placeId: place } : item ? { itemId: item } : null, start, labs("inventory.view"));
  });
}

/**
 * POST /api/labels with { ids, start }: the same sheets for a long list of ids, which would not fit in a URL.
 * It is a read that writes nothing, so it is not a second write path.
 */
export async function POST(request: Request) {
  return route(request, {permission:"inventory.view"}, async ({ db, actor, labs }) => {
    const body = await readJson(request);
    const start = parseStart(body.start == null ? null : String(body.start));
    const ids = Array.isArray(body.ids) ? body.ids.map((id) => String(id).trim()).filter(Boolean) : null;
    return sheets(db, actor, ids ? { ids } : null, start, labs("inventory.view"));
  });
}
