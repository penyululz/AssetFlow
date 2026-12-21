import {sharedNotFound} from "@/lib/edition/ui";

// Keep the same 404 and recovery screen for a missing record and an unavailable one.
export default async function NotFound(){
  const shared=await sharedNotFound();
  if(shared) return shared;
  return <main className="ws ws-center"><section className="ws-card">
    <h1>Page unavailable</h1><p>Check the address or return to AssetFlow.</p>
    <a className="ws-action ws-primary" href="/">Return to home</a>
  </section></main>;
}
