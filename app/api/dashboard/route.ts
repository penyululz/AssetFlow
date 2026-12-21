import {route} from "@/lib/server/http";
import {dashboard} from "@/lib/server/reports/dashboard";

export async function GET(request:Request){
  const q=new URL(request.url).searchParams;
  return route(request,"session",({db,principal})=>dashboard(db,principal,q.get("lab")??"",q.get("from")??undefined,q.get("to")??undefined));
}
