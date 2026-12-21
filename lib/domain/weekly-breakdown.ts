import type {WeekRow} from "@/lib/client/types";

// A carried result can still contribute to availability. It must not appear as a fresh check.
export function weeklyBreakdown(rows:Pick<WeekRow,"departed"|"current">[]){
  let working=0,repair=0;
  for(const row of rows){
    if(row.departed||!row.current||row.current.autoCarried)continue;
    for(const group of row.current.groups){
      if(group.presence==="present"&&group.condition==="working")working+=group.quantity;
      if(group.condition==="needs_repair")repair+=group.quantity;
    }
  }
  return {working,repair};
}
