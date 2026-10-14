/**
 * Linking this computer to a team workspace, from its own Settings.
 *
 * The person types the team workspace's web address. This computer asks it for a pairing code, the person
 * approves the code in a browser where they are signed in to the team workspace, and this computer collects
 * its own key. From then on it keeps a copy of the team's tickets and sends what was written here, through
 * lib/sync/device.ts.
 *
 * All of it happens in this program's own server process, never in the window: the window still talks only to
 * this computer. Nothing is sent anywhere until someone links a workspace, and only to the address they typed.
 * The local workspace's records are never read or written by any of this: the team copy and its outbox live
 * in their own folder, and unlinking leaves both workspaces as they were.
 */
import { execFileSync } from "node:child_process";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { DeviceSync, fileDeviceStore, httpTransport } from "@/lib/sync/device";
import { AppError, validation } from "./errors";

/** The team workspace's folder, beside the local records and apart from them. */
export const teamDir = () => path.join(/* turbopackIgnore: true */ process.env.AM_DATA_DIR ?? process.cwd(), process.env.AM_DATA_DIR ? "team" : ".team");

/** Keeps the device key unreadable to anyone but this Windows account (DPAPI), as the database passwords are. */
export type Sealer = { seal: (plain: string) => string; open: (sealed: string) => string };
const powershell = (script: string, input: string) =>
  execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-Command", script], { input, encoding: "utf8", windowsHide: true }).trim();
export const windowsSealer: Sealer = {
  seal: (plain) =>
    powershell(
      "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect($b, $null, 'CurrentUser'))",
      Buffer.from(plain, "utf8").toString("base64"),
    ),
  open: (sealed) =>
    Buffer.from(
      powershell("Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim()); [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect($b, $null, 'CurrentUser'))", sealed),
      "base64",
    ).toString("utf8"),
};

type Link = { address: string; deviceId: string; user: { id: string; name: string; role: string }; sealedToken: string | null; linkedAt: string };
type Pairing = { address: string; pairingId: string; code: string; expiresAt: string };
export type TeamStatus = {
  linked: boolean;
  address: string | null;
  user: Link["user"] | null;
  pairing: { code: string; expiresAt: string; approveAt: string } | null;
  pending: number;
  review: number;
  lastSyncAt: string | null;
  leaseUntil: string | null;
  canWorkOffline: boolean;
};

/**
 * The address as the person typed it, reduced to its origin. It must be HTTPS, because the key and the team's
 * records travel over it; plain HTTP is accepted only to this same computer, for trying things out.
 */
export function teamAddress(typed: unknown): string {
  const text = typeof typed === "string" ? typed.trim() : "";
  let url: URL;
  try {
    url = new URL(/^[a-z]+:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw validation([{ path: "address", message: "Enter the team workspace's address, for example https://assets.example.org." }]);
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1" || url.hostname === "[::1]";
  if (url.protocol !== "https:" && !(local && url.protocol === "http:")) {
    throw validation([{ path: "address", message: "The address must start with https://. The team's records and this computer's key travel over it." }]);
  }
  if (url.username || url.password) throw validation([{ path: "address", message: "Leave the user name and password out of the address." }]);
  return url.origin;
}

export class TeamLink {
  private device: DeviceSync | null = null;
  private opening: Promise<DeviceSync | null> | null = null;
  constructor(
    private readonly dir: string = teamDir(),
    private readonly fetcher: typeof fetch = fetch,
    private readonly sealer: Sealer = windowsSealer,
  ) {}

  private file = (name: string) => path.join(this.dir, name);
  private async read<T>(name: string): Promise<T | null> {
    const text = await readFile(this.file(name), "utf8").catch((error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      throw error;
    });
    return text === null ? null : (JSON.parse(text) as T);
  }
  private async write(name: string, value: unknown) {
    await mkdir(this.dir, { recursive: true });
    const partial = `${this.file(name)}.${randomUUID()}.part`;
    await writeFile(partial, JSON.stringify(value), { flag: "wx" });
    await rename(partial, this.file(name));
  }

  private async call<T>(address: string, pathname: string, body: unknown): Promise<T> {
    let response: Response;
    try {
      response = await this.fetcher(`${address}${pathname}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(20_000) });
    } catch {
      throw new AppError(409, "TEAM_UNREACHABLE", `The team workspace at ${address} did not answer. Check the address and the connection, then try again.`);
    }
    const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
    if (!response.ok || !answer) {
      if (response.status === 404) throw new AppError(404, "TEAM_NOT_FOUND", answer?.error ?? `There is no AssetFlow team workspace at ${address}, or that pairing has expired.`);
      throw new AppError(409, "TEAM_REFUSED", answer?.error ?? `The team workspace at ${address} answered ${response.status}.`);
    }
    return answer;
  }

  /** The device engine for the linked workspace, opened from its folder as it was left. */
  private async engine(): Promise<DeviceSync | null> {
    if (this.device) return this.device;
    if (this.opening) return this.opening;
    const opening = (async () => {
      const link = await this.read<Link>("link.json");
      if (!link?.sealedToken) return null;
      return DeviceSync.open(fileDeviceStore(this.dir), httpTransport(link.address, this.sealer.open(link.sealedToken), this.fetcher));
    })();
    this.opening = opening;
    try {
      const device = await opening;
      if (this.opening === opening) this.device = device;
      return device;
    }
    finally { if (this.opening === opening) this.opening = null; }
  }
  async requireEngine(): Promise<DeviceSync> {
    const engine = await this.engine();
    if (!engine) throw new AppError(409, "TEAM_NOT_LINKED", "This computer is not linked to a team workspace. Link one under Settings.");
    return engine;
  }

  async status(): Promise<TeamStatus> {
    const link = await this.read<Link>("link.json");
    const pairing = await this.read<Pairing>("pairing.json");
    const engine = await this.engine();
    const state = engine?.status();
    const waiting = pairing && new Date(pairing.expiresAt).getTime() > Date.now() ? pairing : null;
    return {
      linked: Boolean(link?.sealedToken),
      address: link?.sealedToken ? link.address : (waiting?.address ?? link?.address ?? null),
      user: link?.sealedToken ? link.user : null,
      pairing: waiting ? { code: waiting.code, expiresAt: waiting.expiresAt, approveAt: `${waiting.address}/devices` } : null,
      pending: state?.pending ?? 0,
      review: state?.review ?? 0,
      lastSyncAt: state?.lastSyncAt ?? null,
      leaseUntil: state?.leaseUntil ?? null,
      canWorkOffline: state?.canWorkOffline ?? false,
    };
  }

  /** Step 1: ask the team workspace for a code to show here. */
  async connect(input: { address: unknown; name: unknown }): Promise<TeamStatus> {
    const current = await this.read<Link>("link.json");
    if (current?.sealedToken) throw new AppError(409, "TEAM_LINKED", `This computer is already linked to ${current.address}. Unlink it first.`);
    const address = teamAddress(input.address);
    // Pending work written for one workspace is never sent to another one.
    const engine = await DeviceSync.open(fileDeviceStore(this.dir), httpTransport(address, "", this.fetcher));
    if (current && current.address !== address && (engine.status().pending > 0 || engine.status().review > 0)) {
      throw new AppError(409, "TEAM_PENDING", `There is unsent work for ${current.address}. Link that workspace again to send it, or discard it first.`);
    }
    const name = typeof input.name === "string" && input.name.trim() ? input.name.trim().slice(0, 80) : "Windows computer";
    const started = await this.call<{ pairingId: string; code: string; expiresAt: string }>(address, "/api/devices/pair", { name });
    await this.write("pairing.json", { address, pairingId: started.pairingId, code: started.code, expiresAt: started.expiresAt } satisfies Pairing);
    return this.status();
  }

  /** Step 3: collect the key once the person has approved the code; then make the first copy. */
  async finish(): Promise<TeamStatus & { waiting: boolean }> {
    const pairing = await this.read<Pairing>("pairing.json");
    if (!pairing || new Date(pairing.expiresAt).getTime() <= Date.now()) {
      throw new AppError(409, "TEAM_NO_PAIRING", "No code is waiting. Start linking again to get a new one.");
    }
    const claimed = await this.call<{ status: "waiting" } | { status: "paired"; token: string; deviceId: string; user: Link["user"]; leaseUntil: string }>(pairing.address, "/api/devices/pair/claim", { pairingId: pairing.pairingId, code: pairing.code });
    if (claimed.status === "waiting") return { ...(await this.status()), waiting: true };
    const previous = await this.read<Link>("link.json");
    // The approver is only known now. A different person must not discard or send the previous person's work.
    if (previous && (previous.address !== pairing.address || previous.user.id !== claimed.user.id)) {
      const cached = await DeviceSync.open(fileDeviceStore(this.dir), httpTransport(pairing.address, "", this.fetcher));
      if (cached.status().pending > 0 || cached.status().review > 0) {
        // The code has been used up: clear it so the screen offers a fresh start instead of a code that no longer works.
        await this.write("pairing.json", null);
        throw new AppError(409, "TEAM_PENDING", `There is unsent work or work to review for ${previous.user.name} at ${previous.address}. Start linking again and approve as that person to keep working on it.`);
      }
    }
    // A different workspace or person starts with an empty copy only when there is no work to keep.
    if (previous && (previous.address !== pairing.address || previous.user.id !== claimed.user.id)) await this.write("team-cache.json", { version: 0 });
    await this.write("link.json", { address: pairing.address, deviceId: claimed.deviceId, user: claimed.user, sealedToken: this.sealer.seal(claimed.token), linkedAt: new Date().toISOString() } satisfies Link);
    await this.write("pairing.json", null);
    this.device = null;
    this.opening = null;
    await (await this.requireEngine()).sync();
    return { ...(await this.status()), waiting: false };
  }

  async sync() {
    return (await this.requireEngine()).sync();
  }

  /**
   * Forgets the key. The copy and anything still waiting to be sent stay in their folder, so linking the same
   * workspace again sends them; nothing in the local workspace is touched.
   */
  async unlink(): Promise<TeamStatus> {
    const link = await this.read<Link>("link.json");
    if (link) await this.write("link.json", { ...link, sealedToken: null } satisfies Link);
    await this.write("pairing.json", null);
    this.device = null;
    this.opening = null;
    return this.status();
  }
}

/** One link per running program. */
let shared: TeamLink | null = null;
export const teamLink = () => (shared ??= new TeamLink());
