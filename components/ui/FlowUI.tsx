import type {ReactNode} from "react";

export type GlyphName="chevron"|"search"|"info"|"gear"|"key"|"cart"|"move"|"stack"|"pin"|"file"|"bell"|"wrench"|"clipboard"|"box"|"panel"|"home"|"people"|"plus18"|"pin18"|"bell22"|"panel18"|"scan"|"scan18"|"scan22"|"refresh"|"box26"|"clipboard26"|"move26"|"chevron18"|"clock"|"monitor"|"warning"|"upload"|"pencil"|"trash"|"stack24"|"search22"|"panel23"|"home22"|"box22"|"panel22"|"clipboard22"|"stack22"|"building"|"archive"|"check"|"monitor24"|"filter18"|"bookmark18"|"columns18"|"home24"|"box24"|"people24"|"plus24"|"check16"|"check26"|"check24"|"warning26"|"warning24"|"clock24"|"close24"|"wrench24"|"search24"|"info24"|"flask24"|"pencil24"|"archive24"|"undo24"|"back24"|"move24"|"minus24"|"bell24"|"clipboard24"|"cart24"|"file24"|"key24"|"pin24"|"sliders24"|"panel24"|"chevron24"|"down"|"down24"|"building24"|"upload24"|"download24"|"gear24"|"filter24"|"columns24"|"sort24"|"bookmark24"|"trash24"|"link24"|"history"|"calendar"|"pause"|"play"|"unlink"|"list"|"handout"|"undo"|"minus"|"close"|"download"|"sliders"|"link"|"menu22"|"handout26";

/** Icons at their drawn size. A mask follows the active and dark theme colours. */
export function Glyph({name}:{name:GlyphName}){
  const size=Number(name.match(/\d+$/)?.[0]??20);
  return <i aria-hidden="true" className="af-glyph" style={{width:size,height:size,maskImage:"url(/branding/assetflow-ui/"+name+".svg)"}}/>;
}
export function FlowBrand(){
  return <span className="af-brand"><img src="/branding/assetflow-ui/logo.png" width={32} height={32} alt=""/><span>AssetFlow</span></span>;
}
/** Wide gaps around each slash. */
export const gaps=(text:string)=>text.replace(/\s+\/\s+/g,"\u2002 /\u2002 ");
export function FlowHeading({title,kicker,subtitle,action}:{title:string;kicker?:string;subtitle?:string;action?:ReactNode}){
  return <div className="af-heading"><div>{kicker&&<p className="af-cap">{gaps(kicker)}</p>}<h1 tabIndex={-1}>{title}</h1>{subtitle && <p className="af-sub">{gaps(subtitle)}</p>}</div>{action}</div>;
}
export function FlowRow({icon,title,detail,href,onClick,end,disabled}:{icon:GlyphName;title:string;detail?:string;href?:string;onClick?:()=>void;end?:ReactNode;disabled?:boolean}){
  const content=<><span className="af-tile"><Glyph name={icon}/></span><span className="af-copy"><strong>{title}</strong>{detail&&<small>{detail}</small>}</span>{end}<Glyph name="chevron18"/></>;
  return href?<a className="af-row" href={href}>{content}</a>:<button type="button" className="af-row" disabled={disabled} onClick={onClick}>{content}</button>;
}
export function FlowPanel({title,aside,children,testId}:{title:string;aside?:ReactNode;children:ReactNode;testId?:string}){
  return <section className="af-panel" data-testid={testId}><div className="af-panel-title"><h2>{title}</h2>{aside}</div>{children}</section>;
}
export function longDate(day:string){
  return new Intl.DateTimeFormat("en-GB",{weekday:"long",day:"numeric",month:"long",year:"numeric",timeZone:"UTC"}).format(new Date(day+"T00:00:00Z"));
}

export function ModuleIndex({group,site,title,subtitle,primary,run,list,count,children,related,testId}:{
  group:string;site:string;title:string;subtitle:string;primary?:string;run?:()=>void;
  list?:string;count?:number;children:ReactNode;related:ReactNode;testId?:string;
}){
  return <div className="af-module">
    <FlowHeading kicker={group+"  /  "+site} title={title} subtitle={subtitle}
      action={primary&&run&&<button type="button" className="af-primary" onClick={run}>{primary}</button>}/>
    <div className="af-panels">
      <FlowPanel testId={testId} title={list??title} aside={count!==undefined&&<small>{count}</small>}>{children}</FlowPanel>
      <div className="af-stack">
        <FlowPanel title="Related actions">{related}</FlowPanel>
      </div>
    </div>
  </div>;
}
