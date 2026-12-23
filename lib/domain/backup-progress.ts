export type BackupMark={lastAt?:string;failedAt?:string};

/** From a request to its end. `asked` is what was known when the button was pressed: only news after it counts. */
export function follow(asked:BackupMark|undefined,now:BackupMark|undefined):"running"|"done"|"failed"{
  if(now?.lastAt&&now.lastAt!==asked?.lastAt)return "done";
  if(now?.failedAt&&now.failedAt!==asked?.failedAt)return "failed";
  return "running";
}
