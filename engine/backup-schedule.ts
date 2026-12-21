import type { Policy } from "./backup-state";
const day = 86400000;
const dateKey = (epoch:number) => new Date(epoch).toISOString().slice(0,10);

/** A schedule date identifies a run even when its local clock time occurs twice. */
export function schedule(policy:Pick<Policy,"zone"|"time"|"weekdays">, now:Date, last?:string) {
  const {zone="Asia/Kuala_Lumpur", time="08:00", weekdays=[0,1,2,3,4,5,6]} = policy;
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(time) || !weekdays.length ||
    weekdays.some(d=>!Number.isInteger(d)||d<0||d>6)) throw Error("Choose a time and at least one weekday.");
  const fmt = new Intl.DateTimeFormat("en-CA",{timeZone:zone,year:"numeric",month:"2-digit",day:"2-digit",
    hourCycle:"h23",hour:"2-digit",minute:"2-digit"});
  // Represent wall times as UTC numbers solely for calendar arithmetic.
  const wall = (epoch:number) => {
    const p = Object.fromEntries(fmt.formatToParts(epoch).map(x=>[x.type,x.value]));
    return Date.UTC(+p.year!,+p.month!-1,+p.day!,+p.hour!,+p.minute!);
  };
  const resolve = (date:number) => {
    const target = date + (+time.slice(0,2)*60 + +time.slice(3))*60000;
    const candidates = [target-day,target+day].map(x=>target+x-wall(x)).sort((a,b)=>a-b);
    for (const x of candidates) if(wall(x)===target) return x;
    // Spring gap. Advance to the first valid local minute after the jump.
    for (let x=candidates[0]!;x<=candidates[1]!;x+=60000) if(wall(x)>target) return x;
    throw Error("Check the backup time zone.");
  };
  const today = Math.floor(wall(now.getTime())/day)*day;
  const start = last ? Date.parse(last)+day : today;
  if (!Number.isFinite(start) || today-start>36600*day) throw Error("Check the previous backup date.");
  const missed:string[]=[];
  for(let d=start;d<today;d+=day) if(weekdays.includes(new Date(d).getUTCDay())) missed.push(dateKey(d));
  let due:string|undefined;
  for(let d=Math.max(start,today);;d+=day) {
    if(!weekdays.includes(new Date(d).getUTCDay())) continue;
    const at=resolve(d);
    if(at<=now.getTime()) { due=dateKey(d); continue; }
    return {due:due ?? missed.pop(), missed, next:new Date(at).toISOString(),today:dateKey(today)};
  }
}
