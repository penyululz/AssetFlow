/**
 * Measures how long the inventory list takes with many items, so a speed change is decided on numbers,
 * not guesses. It fills a throwaway database in the development cluster (never the real records), runs
 * the same queries the Inventory page sends, prints the middle of five timings for each, and removes the
 * database again.
 *
 *   npx tsx scripts/bench-inventory.ts [items, default 20000]
 */
import { performance } from "node:perf_hooks";
import { listInventory, type InventoryQuery } from "../lib/server/inventory";
import { addLab, openTestDb } from "../tests/helpers/testdb";

const count = Number(process.argv[2] ?? 20000);
const t = await openTestDb("lr3_bench");
try {
  const siteA = (await addLab(t, "Bench A")).lab;
  const siteB = (await addLab(t, "Bench B")).lab;
  const admin = t.admin.id;
  const words = ["Desktop", "Laptop", "Projector", "Router", "Switch", "Oscilloscope", "Multimeter", "Soldering station", "Printer", "Monitor"];
  const owner = t.owner;
  // 2,000 names, as an organisation with many models would have.
  await owner.query(
    `insert into item_names (name, normalized)
     select w || ' model ' || g, lower(w || ' model ' || g)
     from generate_series(1, 200) g, unnest($1::text[]) w`,
    [words],
  );
  await owner.query(
    `insert into items (lab_id, name_id, kind, tracking, quantity, tag, serial, model, created_by, created_at)
     select (case when g % 2 = 0 then $1 else $2 end)::uuid,
            (select id from item_names order by id offset (g % 2000) limit 1),
            'equipment', 'individual', 1,
            'B' || (g % 2) || '-E-' || lpad(g::text, 6, '0'),
            'SN' || md5(g::text), 'M-' || (g % 97), $3::uuid, now() - (g || ' minutes')::interval
     from generate_series(1, $4::int) g`,
    [siteA.id, siteB.id, admin, count],
  );
  // Six in ten items have an assessment, a tenth of those found not working.
  const working = (await owner.query(`select id from ref_options where seed_key = 'functional_condition.working'`)).rows[0].id;
  const broken = (await owner.query(`select id from ref_options where seed_key = 'functional_condition.not_working'`)).rows[0].id;
  await owner.query(
    `with a as (
       insert into assessments (chain_id, number, item_id, assessed_at, assessor_id)
       select gen_random_uuid(), row_number() over (), i.id, now() - interval '1 day', $1::uuid
       from items i where abs(hashtext(i.id::text)) % 10 < 6
       returning id, item_id)
     insert into assessment_groups (assessment_id, quantity, functional_condition_id)
     select a.id, 1, case when abs(hashtext(a.item_id::text)) % 10 = 0 then $3::uuid else $2::uuid end from a`,
    [admin, working, broken],
  );
  await owner.query("analyze");

  const time = async (label: string, query: InventoryQuery) => {
    const runs: number[] = [];
    let total = 0;
    for (let i = 0; i < 5; i++) {
      const start = performance.now();
      const page = await listInventory(t.db, t.admin, query);
      runs.push(performance.now() - start);
      total = page.total;
    }
    runs.sort((a, b) => a - b);
    console.log(`${label.padEnd(38)} ${runs[2]!.toFixed(0).padStart(6)} ms   (${total} matching)`);
  };
  console.log(`\n${count} items\n`);
  await time("first page, newest", {});
  await time("first page, one site", { labId: siteA.id });
  await time("sorted by tag", { sort: "tag" });
  await time("sorted by name", { sort: "name" });
  await time("page 100 (offset 5,000)", { cursor: "5000" });
  await time("search a tag (B0-E-0123)", { q: "B0-E-0123" });
  await time("search a word (projector)", { q: "projector" });
  await time("search a serial piece (ab12)", { q: "ab12" });
  await time("search with no match", { q: "zzzz-nothing" });
  await time("search two letters (sn)", { q: "sn" });
  await time("condition: not working", { conditions: [broken] });
  await time("condition: never assessed", { conditions: ["none"] });
  await time("needs maintenance only", { needsMaintenance: true });
} finally {
  await t.close();
}
