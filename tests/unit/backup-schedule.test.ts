import { expect,test } from "vitest";
import { schedule } from "../../engine/backup-schedule";

const policy = {zone:"America/New_York",time:"02:30",weekdays:[0]};
test("spring gap runs at the first valid minute, autumn repetition runs once",()=>{
  expect(schedule(policy,new Date("2026-03-08T06:50Z")).next).toBe("2026-03-08T07:00:00.000Z");
  const fall = {...policy,time:"01:30"};
  expect(schedule(fall,new Date("2026-11-01T05:00Z")).next).toBe("2026-11-01T05:30:00.000Z");
  expect(schedule(fall,new Date("2026-11-01T06:15Z"),"2026-11-01").due).toBeUndefined();
});
test("a zone change updates the preview and invalid settings fail",()=>{
  const now = new Date("2026-12-17T00:00Z");
  expect(schedule({zone:"Asia/Kuala_Lumpur",time:"09:00"},now).next).toBe("2026-12-17T01:00:00.000Z");
  expect(schedule({zone:"UTC",time:"09:00"},now).next).toBe("2026-12-17T09:00:00.000Z");
  expect(()=>schedule({weekdays:[]},now)).toThrow();
});
