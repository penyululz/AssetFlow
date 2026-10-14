import { AppError, validation } from "@/lib/server/errors";
import { readJson, route } from "@/lib/server/http";
import { teamLink } from "@/lib/server/team";
import { LeaseExpired } from "@/lib/sync/device";

/**
 * GET /api/team : whether this computer is linked to a team workspace, its copy of the team's tickets, and
 * what is waiting to be sent or to be reviewed.
 * POST /api/team { op, ... } : link, finish linking, sync, unlink, and the changes that can be written offline.
 *
 * Only in this computer's own local workspace. A copy of AssetFlow that is itself a team workspace has
 * nothing to link to.
 */
async function link(actor: { localWorkspace?: true }) {
  if (!actor.localWorkspace) throw new AppError(404, "NOT_FOUND", "Linking to a team workspace is done from AssetFlow on a Windows computer.");
  return teamLink();
}

export async function GET(request: Request) {
  return route(request, async ({ actor }) => {
    const team = await link(actor);
    const status = await team.status();
    if (!status.linked) return { status, tickets: [], pending: [], review: [], options: null };
    const engine = await team.requireEngine();
    return { status, tickets: engine.tickets(), pending: engine.pending(), review: engine.reviewList(), options: engine.options() };
  });
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const requestIdOf = (value: unknown) => (typeof value === "string" && /^[0-9a-f-]{36}$/i.test(value) ? value : undefined);

export async function POST(request: Request) {
  return route(request, async ({ actor }) => {
    const team = await link(actor);
    const body = await readJson(request);
    try {
      switch (body.op) {
        case "connect":
          return { status: await team.connect({ address: body.address, name: body.name }) };
        case "finish":
          return { status: await team.finish() };
        case "sync":
          return { report: await team.sync(), status: await team.status() };
        case "unlink":
          return { status: await team.unlink() };
        case "ticket": {
          const engine = await team.requireEngine();
          const subject = text(body.subject).trim();
          const description = text(body.description).trim();
          const issues = [
            ...(subject ? [] : [{ path: "subject", message: "Say in a few words what you need." }]),
            ...(description ? [] : [{ path: "description", message: "Describe the problem or the request." }]),
            ...(text(body.categoryId) ? [] : [{ path: "categoryId", message: "Choose a category." }]),
          ];
          if (issues.length) throw validation(issues);
          const tempId = await engine.createTicket({ subject, description, categoryId: text(body.categoryId), priorityId: text(body.priorityId) || null }, new Date(), requestIdOf(body.requestId));
          return { tempId, status: await team.status() };
        }
        case "comment": {
          const engine = await team.requireEngine();
          if (!text(body.body).trim()) throw validation([{ path: "body", message: "Write the message." }]);
          await engine.addComment(text(body.ticketId), text(body.body).trim(), body.internal === true, new Date(), requestIdOf(body.requestId));
          return { status: await team.status() };
        }
        case "retry": {
          const engine = await team.requireEngine();
          await engine.retryReviewed(Number(body.index), body.payload);
          return { status: await team.status() };
        }
        case "discard": {
          const engine = await team.requireEngine();
          await engine.discardReviewed(Number(body.index));
          return { status: await team.status() };
        }
        default:
          throw validation([{ path: "op", message: "Unknown request." }]);
      }
    } catch (error) {
      if (error instanceof LeaseExpired) throw new AppError(409, "LEASE_EXPIRED", error.message);
      throw error;
    }
  });
}
