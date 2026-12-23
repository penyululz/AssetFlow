import { can } from "@/lib/domain/permissions";
import { sql } from "drizzle-orm";
import { route } from "@/lib/server/http";
import { requirePermission } from "@/lib/server/principal";
import { rows } from "@/lib/server/db";
import { UUID } from "@/lib/server/query-helpers";
import { forbidden } from "@/lib/server/errors";
import { fieldsFor } from "@/lib/server/assets/custom-fields";
import { previewTags } from "@/lib/server/actions/item-create";
import { KINDS } from "@/lib/domain/tags";
import { listPlaces } from "@/lib/server/sites/places";

export async function GET(request:Request){
  return route(request,{permission:"inventory.view"},async ({db,principal,actor})=>{
    const query=new URL(request.url).searchParams;
    const lab=query.get("lab") ?? "";
    const type=query.get("type") ?? "";
    if(!UUID.test(lab)) throw forbidden("Choose a site.");
    requirePermission(principal,"inventory.view",lab);
    const types=rows<{id:string;label:string}>(await db.execute(sql`
      select id,label from ref_options where field='product_type' and archived_at is null order by label`));
    const places=(await listPlaces(db,actor,{labId:lab},[lab])).map(({id,path})=>({id,path}));
    const fields=types.some(t=>t.id===type)?await fieldsFor(db,type):[];
    const people=can(principal.grants,"people.view",null) && can(principal.grants,"inventory.edit",lab)
      ? rows<{id:string;name:string}>(await db.execute(sql`select id,name from people where active order by name,id`)):null;
    // The tags a new record would get, only when asked for: the add forms show them before anything is saved.
    const kind=KINDS.find(k=>k===query.get("kind"));
    const wanted=Math.min(Number(query.get("tags"))||0,100);
    const tags=kind&&wanted>0?await previewTags(db,lab,kind,types.some(t=>t.id===type)?type:null,wanted):undefined;
    return {types,places,fields,people,...(tags?{tags}:{})};
  });
}
