import {sql} from "drizzle-orm";
import {TAG_PREFIX} from "@/lib/domain/tag-prefixes";
import type {Actor} from "../auth";
import {rows,type Tx} from "../db";
import {conflict,validation} from "../errors";
import {getSettings,parseSettings,runSettingsUpdate} from "../settings";
import {parseRefId,runRefUpdate} from "./reference";

function tagChange(raw:unknown){
  const {id}=parseRefId(raw);
  const {tagPrefix,expectedVersion}=raw as Record<string,unknown>;
  const prefix=typeof tagPrefix==="string"?tagPrefix.trim().toUpperCase():null;
  if(prefix===null||(prefix&&!TAG_PREFIX.test(prefix)))throw validation([{path:"tagPrefix",message:"Use 2 to 5 letters or digits starting with a letter, or leave it blank."}]);
  if(typeof expectedVersion!=="number"||!Number.isInteger(expectedVersion))throw validation([{path:"expectedVersion",message:"Select the product type again."}]);
  return {id,expectedVersion,tagPrefix:prefix||null};
}

export function parseAssetDefaults(raw:unknown){
  const {checkoutDueDays,licenceWarningDays,prefix}=(raw??{}) as Record<string,unknown>;
  if(checkoutDueDays===undefined)throw validation([{path:"checkoutDueDays",message:"Check the suggested loan period."}]);
  return {checkoutDueDays,licenceWarningDays,prefix:prefix===undefined?undefined:tagChange(prefix)};
}

export async function saveAssetDefaults(tx:Tx,actor:Actor,input:ReturnType<typeof parseAssetDefaults>){
  const settings=parseSettings({...await getSettings(tx),checkoutDueDays:input.checkoutDueDays,licenceWarningDays:input.licenceWarningDays});
  if(input.prefix){
    const current=rows<{label:string}>(await tx.execute(sql`
      select label from ref_options where id=${input.prefix.id} and field='product_type' and archived_at is null for update`))[0];
    if(!current)throw conflict("VERSION_CONFLICT","Select an active product type.");
    await runRefUpdate(tx,actor,{...input.prefix,label:current.label});
  }
  return runSettingsUpdate(tx,actor,settings);
}
