import { borrowerNames, listCheckouts, listRequests } from "@/lib/server/movements/checkouts";
import { handoutStates } from "@/lib/server/movements/reservations";
import { route } from "@/lib/server/http";
import { requireAnywhere } from "@/lib/server/principal";

const PAGE = 100;
const id = (value: string | null) => (value && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

/**
 * GET /api/checkouts?item=&lab=&active=1&overdue=1&q=&after=
 * Checkouts (100 at a time, those still out first), the requests in the same scope,
 * and the handovers still waiting to be confirmed. With names=1, only the names to offer when something is handed out.
 *
 * In a shared workspace: checkouts and everyone's requests at the sites where the person hands out, their own
 * requests where they may only ask, and the handovers waiting for them. Someone who may do neither is refused.
 */
export async function GET(request: Request) {
  return route(request, "session", async ({ db, actor, principal, labs }) => {
    const handout = labs("loans.handout");
    const ask = labs("loans.request");
    const none = (scope: "all" | string[]) => scope !== "all" && scope.length === 0;
    if (none(handout) && none(ask)) requireAnywhere(principal, "loans.handout");
    const query = new URL(request.url).searchParams;
    // Names for the hand-out form to offer. Only the computer that keeps the records gives out everybody's.
    if (query.get("names") === "1") return { borrowers: principal.kind === "local" ? await borrowerNames(db) : [] };
    const scope = { labId: id(query.get("lab")), itemId: id(query.get("item")) };
    const found = none(handout)
      ? []
      : await listCheckouts(db, actor, { ...scope, labs: handout, status: query.get("active") === "1" ? "active" : undefined, overdue: query.get("overdue") === "1", q: query.get("q") ?? undefined, after: query.get("after") ?? undefined, limit: PAGE + 1 });
    const more = found.length > PAGE;
    const checkouts = more ? found.slice(0, PAGE) : found;
    const theirs = none(handout) ? [] : await listRequests(db, actor, { ...scope, labs: handout });
    const waiting = theirs.filter((request) => ["pending", "reserved", "partly_fulfilled"].includes(request.status));
    const states = await handoutStates(db, waiting.map((request) => request.itemId));
    for (const request of waiting) request.handout = states.get(request.itemId);
    const own = none(ask) || handout === "all" ? [] : await listRequests(db, actor, { ...scope, labs: ask, requesterId: actor.id });
    const personal=principal.kind==="account" && !none(ask)
      ? (await listCheckouts(db,actor,{...scope,labs:ask,recipientUserId:actor.id}))
        .map(({id,ref,itemName,tag,included,quantity,outstanding,dueDate,checkedOutAt,checkedOutBy,acceptance,acceptanceAt,acceptanceNote,status,version})=>
          ({id,ref,itemName,tag,included,quantity,outstanding,dueDate,checkedOutAt,checkedOutBy,acceptance,acceptanceAt,acceptanceNote,status,version})):[];
    return {
      checkouts,
      nextCursor: more ? checkouts[PAGE - 1]!.cursor : null,
      requests: [...theirs, ...own.filter((request) => !theirs.some((other) => other.id === request.id))].map((request) => ({ ...request, mine: request.requesterId === actor.id })),
      ...(principal.kind==="account"?{personal}:{}),
      awaitingMe: scope.itemId ? [] : principal.kind==="account" ? personal.filter(c=>c.acceptance==="pending" && c.status==="active")
        : await listCheckouts(db, actor, { awaitingMe: true }),
    };
  });
}
