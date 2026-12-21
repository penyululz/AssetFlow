import { addLab, mutate, type TestDb } from "./testdb";

export async function seedSites(t: TestDb) {
  const create = async (site: string, name: string) => {
    const { lab } = await addLab(t, site);
    const { item } = await mutate<{ item: { id: string; tag: string; version: number } }>(t.db, t.admin, "item.create", {
      labId: lab.id, kind: "equipment", name, tracking: "individual",
    });
    return { lab, item: { ...item, name } };
  };
  // AM_FIGMA_NAMES=1 uses names as short as the Figma examples so captures line up. Normal runs keep the long names.
  const short = process.env.AM_FIGMA_NAMES === "1";
  const a = await create(short ? "North Campus" : "North Campus Information Technology and Engineering Laboratory",
    short ? "Precision microscope" : "Precision microscope with digital camera and adjustable projection stand");
  const b = await create("South Campus", "Restricted balance");
  const priorityId = (await t.owner.query("select id from ref_options where seed_key like 'priority.%' order by sort_order limit 1")).rows[0].id;
  const order = await mutate(t.db, t.admin, "workorder.create", { itemId: a.item.id, priorityId, title: "Repair microscope focus" });
  return { a, b, order, priorityId };
}

/** Additional grants for the two-site workflow tests. */
export function workflowUsers(sites: Awaited<ReturnType<typeof seedSites>>) {
  const north = (roleKey: string) => ({roleKey, labId:sites.a.lab.id});
  return {
    technician:[north("technician")], colleague:[north("technician")],
    approver:[north("approver")], requester:[north("requester")], newstaff:[north("technician")],
    combined:[north("technician"),north("approver"),{roleKey:"requester",labId:sites.b.lab.id}],
    unassigned:[],
  };
}
