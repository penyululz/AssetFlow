import {route} from "@/lib/server/http";
import {listSuppliers} from "@/lib/server/purchasing/suppliers";
import {requirePermission} from "@/lib/server/principal";
import {can} from "@/lib/domain/permissions";
import {isUuid} from "@/lib/server/query-helpers";
import {forbidden} from "@/lib/server/errors";

export async function GET(request: Request) {
  return route(request,"session",async({db,principal})=>{
    if(principal.kind==="local") return {suppliers:await listSuppliers(db)};
    const lab=new URL(request.url).searchParams.get("lab");
    if(!isUuid(lab)) throw forbidden("Choose a site.","NOT_ALLOWED");
    requirePermission(principal,"purchasing.order",lab);
    const directory=await listSuppliers(db);
    return {suppliers:can(principal.grants,"reference.manage",null)?directory:
      directory.filter(s=>s.active).map(({name,id,active})=>({name,id,active}))};
  });
}
