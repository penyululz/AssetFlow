"use client";
import {useSearchParams} from "next/navigation";
import {fridayOnOrAfter,todayIn} from "@/lib/domain/weeks";
import {useShell} from "./AppShell";
import {InventoryScreen} from "../assets/InventoryScreen";
import {StockHome} from "../assets/StockHome";
import {FlowHeading,FlowPanel,FlowRow,longDate} from "../ui/FlowUI";
import {LabsScreen} from "../sites/LabsScreen";
import {WeekScreen} from "../inspections/WeekScreen";

export function LocalInventory(){
  const query=useSearchParams();
  const shell=useShell();
  if(query.get("view")!=="stock")return <InventoryScreen/>;
  return <div className="af-local-page ws af-local-stock">
    <StockHome lab={query.get("lab")??""} write create addLocalSupply={shell.openAddItem}/>
  </div>;
}

export function LocalSites(){
  const query=useSearchParams();
  const {summary}=useShell();
  const view=query.get("view");
  const week=fridayOnOrAfter(todayIn());
  const site=summary.labs.find(s=>s.id===query.get("lab"))??summary.labs.find(s=>s.id===summary.lastUsed?.labId)??summary.labs[0];
  const target=site?"/labs/"+site.id+"/week/"+week:"/labs?new=1";
  if(query.has("new")||view!=="sites"&&view!=="inspections"&&view!=="review"&&view!=="checklist")return <LabsScreen/>;
  if(site&&view==="review")return <WeekScreen labId={site.id} friday={week} initialStep={4}/>;
  if(site&&view==="checklist")return <WeekScreen labId={site.id} friday={week} initialStep={3}/>;
  const checks=view==="inspections";
  return <div className="af-local-page">
    <FlowHeading title={checks?"Weekly inspections":"Sites"} kicker={(checks?"Inspections":"Assets")+" / On this PC"}
      subtitle={checks?"Week ending "+longDate(week)+".":"Manage where equipment is kept and who is responsible."}
      action={<a className="af-primary" href={checks?target:"/labs?new=1"}>{checks&&site?(summary.weeks[site.id]?.checked?"Continue inspection":"Start inspection"):"Create site"}</a>}/>
    <div className="af-panels">
      <FlowPanel title={checks?"Choose a site":"All sites"} aside={<small>{summary.labs.length}</small>}>
        {!site&&<p>Create a site to start recording equipment.</p>}
        {summary.labs.map(s=><FlowRow key={s.id} title={s.name} icon={checks?"monitor":"building"}
          detail={checks?(summary.weeks[s.id]?.checked??0)+" checked · "+(summary.weeks[s.id]?.status??"Not started"):s.code+" · "+(summary.labItemCounts[s.id]??0)+" assets"}
          href={checks?"/labs/"+s.id+"/week/"+week:"/places?lab="+s.id}/>)}
      </FlowPanel>
      <div className="af-stack">
        <FlowPanel title="Related actions">
          {checks&&summary.labs.length>1&&<label>Inspection site<select value={site?.id} onChange={e=>location.assign("/labs?view=inspections&lab="+e.target.value)}>{summary.labs.map(s=><option key={s.id} value={s.id}>{s.name}</option>)}</select></label>}
          {checks?<><FlowRow title="Checklist" icon="clipboard" detail="Review site requirements" href={site?"/labs?view=checklist&lab="+site.id:"/checklists"}/>
            <FlowRow title="Submitted reports" icon="file" detail="Weekly records" href="/reports"/>
            {site&&<FlowRow title="Review inspection" icon="clipboard" detail={site.name} href={"/labs?view=review&lab="+site.id}/>}</>:
          <><FlowRow title="Rooms and storage" icon="pin" detail="Manage places" href="/places"/>
            <FlowRow title="People in charge" icon="people" detail="Contact directory" href="/people"/>
            <FlowRow title="Weekly checks" icon="clipboard" detail="Inspect a site" href="/labs?view=inspections"/>
            <FlowRow title="Manage sites" icon="building" detail="Edit, archive or restore a site" href="/labs?view=manage"/></>}
        </FlowPanel>
      </div>
    </div>
  </div>;
}
