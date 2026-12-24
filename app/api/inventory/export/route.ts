import { NextResponse } from "next/server";
import { todayIn } from "@/lib/domain/weeks";
import { validation } from "@/lib/server/errors";
import { route } from "@/lib/server/http";
import { exportInventory } from "@/lib/server/assets/inventory-export";
import { inventoryQuery } from "@/lib/server/assets/inventory-query";

const TYPE = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", csv: "text/csv; charset=utf-8" };

/**
 * GET /api/inventory/export?format=xlsx|csv&<the filters of /api/inventory> : the assets those filters show, as a file.
 * Built on request; nothing is stored. It holds purchase prices and notes, which a shared workspace gives only to some,
 * so for now it is offered only on the computer that keeps the records.
 */
export async function GET(request: Request) {
  return route(request, "unmapped", async ({ db, actor }) => {
    const query = new URL(request.url).searchParams;
    const format = query.get("format");
    if (format !== "xlsx" && format !== "csv") throw validation([{ path: "format", message: "Choose Excel or CSV." }]);
    const body = await exportInventory(db, actor, inventoryQuery(query), format);
    return new NextResponse(new Uint8Array(body), {
      headers: { "Content-Type": TYPE[format], "Content-Disposition": `attachment; filename="AssetFlow assets ${todayIn()}.${format}"`, "Cache-Control": "no-store" },
    });
  });
}
