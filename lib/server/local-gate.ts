/**
 * The checks for a browser on this computer: it must use one of the computer's own names, and a write must come from
 * the AssetFlow page itself. Nothing here reads the database.
 */
import { forbidden } from "./errors";

export type NetworkIngress = "lan" | "public";
export type NetworkRoute = { ingress: NetworkIngress; origin: string; source: string };
/** Where a request came from, whichever way in. `source` is what failed sign-ins are counted against. */
export type Where = { ingress: "loopback"; origin: null; source: string } | NetworkRoute;
export const HERE: Where = { ingress: "loopback", origin: null, source: "loopback" };

export const badHost = () => forbidden("Open AssetFlow using its address on this computer.", "BAD_HOST");
export const badOrigin = () => forbidden("This request did not come from the AssetFlow page.", "BAD_ORIGIN");

export function checkLocalHost(head: Headers): void {
  if (!/^(?:localhost|127\.0\.0\.1|\[::1\])(?::\d{1,5})?$/i.test(head.get("host") ?? "")) throw badHost();
}

export const isWrite = (request: Request) => request.method !== "GET" && request.method !== "HEAD";
export function checkSameSite(request: Request): void {
  if (request.headers.get("sec-fetch-site") === "cross-site") throw badOrigin();
}
/**
 * A read asked for by another website is refused too. The browser would hide the answer from that site, but the work
 * would still be done, and how long it took would tell something. Opening an address as a page stays allowed: that is
 * how Google sends the person back after linking a Drive.
 */
export function checkReadSite(request: Request): void {
  if (request.headers.get("sec-fetch-mode") !== "navigate") checkSameSite(request);
}

/** A write must come from the AssetFlow page itself. */
export function checkLocalOrigin(request: Request, head: Headers): void {
  if (!isWrite(request)) return checkReadSite(request);
  checkSameSite(request);
  const origin = request.headers.get("origin");
  if (!origin) return; // native clients do not send Origin; browser cross-site requests were checked above
  let originHost: string | null = null;
  try {
    originHost = new URL(origin).host;
  } catch {
    originHost = null;
  }
  if (originHost !== head.get("host")) throw badOrigin();
}
