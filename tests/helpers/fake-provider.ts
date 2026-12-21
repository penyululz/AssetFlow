/** Stands in for Cloudflare's API with the same shapes. Nothing leaves the test. */
export const TOKEN = "synthetic_token_0123456789abcdef";
type Row = Record<string, unknown> & { id: string; name: string };

export function fakeProvider() {
  const zones: Row[] = [{ id: "z1", name: "campus.example", account: { id: "acc" } }];
  const records: Row[] = [];
  const tunnels: Row[] = [];
  const routes: Record<string, unknown> = {};
  const calls: string[] = [];
  let failAt = "";
  let down = false;
  let n = 0;
  const send = async (url: string, init: RequestInit): Promise<Response> => {
    const { pathname, searchParams } = new URL(url);
    const path = pathname.replace("/client/v4", "");
    const what = `${init.method} ${path}`;
    calls.push(what);
    if (down) throw new Error(`connect ${TOKEN}`);
    if ((init.headers as Record<string, string>).Authorization !== `Bearer ${TOKEN}`) return Response.json({ success: false, errors: [{ message: "bad" }] }, { status: 403 });
    const body = init.body ? JSON.parse(String(init.body)) : null;
    const reply = (result: unknown) => {
      if (failAt && what.startsWith(failAt)) {
        failAt = "";
        return Response.json({ success: false, errors: [{ message: "secret account detail" }] }, { status: 500 });
      }
      return Response.json({ success: true, result });
    };
    const id = path.split("/").at(-1)!;
    const one = (list: Row[]) => {
      const at = list.findIndex((row) => row.id === id);
      if (at < 0) return new Response("{}", { status: 404 });
      return reply(init.method === "DELETE" ? list.splice(at, 1) : list[at]);
    };
    const many = (list: Row[], prefix: string) => {
      if (init.method === "GET") return reply(list.filter((row) => row.name === searchParams.get("name")));
      const made = { ...body, id: `${prefix}${++n}` } as Row;
      list.push(made);
      return reply(made);
    };
    if (path === "/zones") return many(zones, "z");
    if (path === "/zones/z1/dns_records") return many(records, "r");
    if (path.startsWith("/zones/z1/dns_records/")) return one(records);
    if (path === "/accounts/acc/cfd_tunnel") return many(tunnels, "t");
    if (path.endsWith("/configurations")) {
      routes[path.split("/")[4]!] = body;
      return reply({});
    }
    if (path.endsWith("/token")) return reply("connector-credential");
    return one(tunnels);
  };
  return { send, records, tunnels, routes, calls, fail: (at: string) => { failAt = at; }, cut: (value: boolean) => { down = value; } };
}
