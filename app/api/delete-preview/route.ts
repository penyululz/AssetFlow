import { deletePlan, DELETE_KINDS, type DeleteKind } from "@/lib/server/delete";
import { deletionReview } from "@/lib/server/assets/asset-access";
import { forbidden, validation } from "@/lib/server/errors";
import { route } from "@/lib/server/http";

/** GET /api/delete-preview?kind=&id= : what deleting an archived thing would remove, and whether it can be deleted now. */
export async function GET(request: Request) {
  return route(request, {permission:"inventory.delete"}, async ({ db, actor, principal }) => {
    const query = new URL(request.url).searchParams;
    const kind = query.get("kind") ?? "";
    const id = query.get("id") ?? "";
    if (!(DELETE_KINDS as readonly string[]).includes(kind) || !/^[0-9a-f-]{36}$/i.test(id)) throw validation([{ path: "id", message: "That record no longer exists." }]);
    if(principal.kind==="account"){
      if(kind!=="item") throw forbidden("Unavailable.");
      return db.transaction(tx=>deletionReview(tx,principal,id));
    }
    return { plan: await deletePlan(db, actor, kind as DeleteKind, id) };
  });
}
