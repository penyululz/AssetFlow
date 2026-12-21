import {test,expect} from "vitest";
import type {WeekRow} from "@/lib/client/types";
import {weeklyBreakdown} from "@/lib/domain/weekly-breakdown";

test("count only checked units, including confirmed groups, excluding automatic carry and departures",()=>{
  const current:NonNullable<WeekRow["current"]>={checkedAt:"2026-12-18",checkedBy:"Test",carried:true,groups:[
    {id:"one",presence:"present",condition:"working",quantity:2,note:null},
    {id:"two",presence:"present",condition:"needs_repair",quantity:3,note:null},
    {id:"three",presence:"loaned",condition:"not_tested",quantity:5,note:null}
  ]};
  expect(weeklyBreakdown([{current,departed:null},{current:null,departed:null},
    {current,departed:"Moved"},{current:{...current,autoCarried:true},departed:null}])).toEqual({working:2,repair:3});
  expect(weeklyBreakdown([])).toEqual({working:0,repair:0});
});
