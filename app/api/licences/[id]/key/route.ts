import {route} from "@/lib/server/http";
import {isUuid} from "@/lib/server/query-helpers";
import {licenceAccess,licenceSite,revealLicenceKey} from "@/lib/server/purchasing/licences";

export async function POST(request:Request,{params}:{params:Promise<{id:string}>}){
  return route(request,"session",async({db,actor,principal})=>{
    const {id}=await params;
    const key=isUuid(id)?id:"00000000-0000-0000-0000-000000000000";
    return db.transaction(async tx=>{
      const lab=await licenceSite(tx,key,true);
      await licenceAccess(tx,principal,lab,true);
      return revealLicenceKey(tx,actor,key);
    },{isolationLevel:"repeatable read"});
  });
}
