import type {Permission} from "./permissions";

type Destination={title:string;permission:Permission|null;record:"asset"|"repair"|"audit"|"inspection"|null;scope:"session"|"site"|"workspace"|"private"};
/** Only implemented pages can be returned to, listed or opened. Route handlers still check the current account. */
export const destinations={
  home:{title:"Home",permission:null,scope:"session",record:null},
  inventory:{title:"Assets",permission:"inventory.view",scope:"site",record:"asset"},
  maintenance:{title:"Maintenance",permission:"repairs.work",scope:"site",record:"repair"},
  audits:{title:"Asset audits",permission:"audits.perform",scope:"site",record:"audit"},
  // Requests and reservations; open to the site's requesters and to the staff who hand out.
  transfers:{title:"Transfers",permission:"transfers.dispatch",scope:"site",record:null},
  checkouts:{title:"Loans",permission:"loans.request",scope:"site",record:null},
  inspections:{title:"Weekly inspection",permission:"inspections.perform",scope:"site",record:null},
  // A submitted week is opened from the list by its reviewers, and from the week by its inspectors.
  import:{title:"Import workbook",permission:"imports.run",scope:"site",record:null},
  jobs:{title:"Background work",permission:null,scope:"session",record:null},
  reports:{title:"Reports",permission:"inspections.review",scope:"site",record:"inspection"},
  purchases:{title:"Purchases",permission:"purchasing.request",scope:"site",record:null},
  licences:{title:"Licences",permission:"licences.manage",scope:"site",record:null},
  tickets:{title:"Support requests",permission:"tickets.submit",scope:"site",record:null},
  notifications:{title:"Notifications",permission:null,scope:"session",record:null},
  settings:{title:"Settings",permission:null,scope:"session",record:null},
  staff:{title:"Users and access",permission:"accounts.manage",scope:"workspace",record:null},
  "devices":{title:"My devices",permission:null,scope:"session",record:null},
  "activity":{title:"My activity",permission:null,scope:"session",record:null},
  "settings/backups":{title:"Backup health",permission:"backup.health",scope:"private",record:null},
} as const satisfies Record<string,Destination>;
export type HostedPage=keyof typeof destinations;
export const hostedPages=Object.keys(destinations) as HostedPage[];
/** Other words people type when they look for a page, including the names used before 3.4. */
const alsoCalled:Partial<Record<HostedPage,string>>={
  inventory:"inventory equipment stock supplies",maintenance:"repairs work orders faults",checkouts:"checkouts borrow bookings reservations",
  inspections:"inspections checks",audits:"count",purchases:"procurement buying orders suppliers",tickets:"tickets faults help",
  licences:"licenses software",jobs:"downloads exports",notifications:"inbox alerts",staff:"accounts people roles",
  settings:"account preferences sites",devices:"sessions",activity:"history",import:"excel","settings/backups":"recovery restore"
};
/** Whether typed words name this page, by its title or by another common name. */
export function pageMatches(page:HostedPage,typed:string){
  const q=typed.trim().toLowerCase();
  return !!q&&(destinations[page].title.toLowerCase()+" "+(alsoCalled[page]??"")).includes(q);
}
export function pageURL(page:HostedPage,lab?:string){
  return (page==="home"?"/":"/"+page)+(lab?"?lab="+encodeURIComponent(lab):"");
}
export function returnPath(path:string|null){
  if(!path || path==="/") return "/";
  for(const key of hostedPages){
    const base=pageURL(key);
    if(path===base) return path;
    if(destinations[key].record && path.startsWith(base+"/") &&
      /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(path.slice(base.length+1))) return path;
  }
  return "/";
}
