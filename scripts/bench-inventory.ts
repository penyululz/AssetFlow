/**
 * Measures how long the inventory list takes with many items, so a speed change is decided on numbers,
 * not guesses. It fills a throwaway database in the development cluster (never the real records), runs
 * the same queries the Inventory page sends, prints the middle of five timings (by default) for each, and removes the
 * database again.
 *
 * Every item also gets a weekly result in each of the last `weeks` weeks, so the current-condition lookup
 * (Maintenance, the Home "not working" count) is measured against a year of history, not an empty table.
 * At the defaults that is 20,000 x 52 = 1,040,000 weekly results.
 *
 *   npx tsx scripts/bench-inventory.ts [items, default 20000] [weeks, default 52] [runs, default 5]
 *
 * With one run, the timing printed is that run, not a middle value.
 */
import { sql } from "drizzle-orm";
import { performance } from "node:perf_hooks";
import { attention } from "../lib/server/reports/attention";
import { currentConditionJoin, currentHasGroup } from "../lib/server/assets/condition";
import { rows } from "../lib/server/db";
import { listInventory, type InventoryQuery } from "../lib/server/assets/inventory";
import { borrowerNames, listCheckouts, type CheckoutQuery } from "../lib/server/movements/checkouts";
import { addLab, openTestDb } from "../tests/helpers/testdb";

const count = Number(process.argv[2] ?? 20000);
const weeks = Number(process.argv[3] ?? 52);
const runs = Math.max(1, Number(process.argv[4] ?? 5));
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
  // A year of weekly checks: one inspection per site and Friday, and one result per item in each. Most are
  // working; one in twenty not working; one in thirty on loan and not tested (a week that says nothing).
  const started = performance.now();
  await owner.query(
    `insert into inspections (lab_id, week_ending, created_by, status)
     select l.id, (current_date - ((extract(isodow from current_date)::int + 2) % 7)) - 7 * w, $1::uuid, 'approved'
     from generate_series(0, $2::int - 1) w, unnest(array[$3::uuid, $4::uuid]) l(id)`,
    [admin, weeks, siteA.id, siteB.id],
  );
  await owner.query(
    `insert into observations (inspection_id, item_id, quantity, presence, condition, checked_by, checked_at, pool_revision)
     select ins.id, i.id, 1,
            case when abs(hashtext(i.id::text || ins.week_ending::text)) % 30 = 0 then 'loaned' else 'present' end,
            case when abs(hashtext(i.id::text || ins.week_ending::text)) % 30 = 0 then 'not_tested'
                 when abs(hashtext(ins.week_ending::text || i.id::text)) % 20 = 0 then 'not_working' else 'working' end,
            $1::uuid, ins.week_ending + interval '10 hours', i.pool_revision
     from inspections ins join items i on i.lab_id = ins.lab_id`,
    [admin],
  );
  const seeded = Number((await owner.query("select count(*)::int as n from observations")).rows[0].n);
  console.log(`seeded ${seeded} weekly results (${weeks} weeks) in ${((performance.now() - started) / 1000).toFixed(0)} s`);
  // One asset in ten is out now, and there are one and a half earlier loans for every asset, by 500 different people.
  await owner.query(
    `insert into checkouts (item_id, quantity, returned_quantity, status, recipient_kind, recipient_name, due_date, checked_out_by, checked_out_at)
     select i.id, 1, case when past then 1 else 0 end, case when past then 'returned' else 'active' end, 'person',
            'Borrower ' || abs(hashtext(i.id::text || n::text)) % 500, current_date + (abs(hashtext(i.id::text)) % 60 - 20), $1::uuid, now() - (n || ' days')::interval
     from items i cross join generate_series(0, 2) n cross join lateral (select n > 0 as past) p
     where case when past then abs(hashtext(n::text || i.id::text)) % 4 < 3 else abs(hashtext(i.id::text || 'out')) % 10 = 0 end`,
    [admin],
  );
  await owner.query("analyze");

  const time = async (label: string, query: InventoryQuery) => {
    const took: number[] = [];
    let total = 0;
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      const page = await listInventory(t.db, t.admin, query);
      took.push(performance.now() - start);
      total = page.total;
    }
    took.sort((a, b) => a - b);
    console.log(`${label.padEnd(38)} ${took[Math.floor(runs / 2)]!.toFixed(0).padStart(6)} ms   (${total} matching)`);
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
  await time("status: available", { bucket: "available" });
  await time("can be lent now", { lendable: true });

  const timeOf = async (label: string, run: () => Promise<string>) => {
    const took: number[] = [];
    let said = "";
    for (let i = 0; i < runs; i++) {
      const start = performance.now();
      said = await run();
      took.push(performance.now() - start);
    }
    took.sort((a, b) => a - b);
    console.log(`${label.padEnd(38)} ${took[Math.floor(runs / 2)]!.toFixed(0).padStart(6)} ms   (${said})`);
  };
  const loans = async (query: CheckoutQuery) => `${(await listCheckouts(t.db, t.admin, { limit: 101, ...query })).length} of the first 101`;
  await timeOf("Loans: out now", () => loans({ status: "active" }));
  await timeOf("Loans: one borrower, out now", () => loans({ status: "active", q: "borrower 12" }));
  await timeOf("Loans: one borrower, returned as well", () => loans({ q: "borrower 123" }));
  await timeOf("Loans: search with no match", () => loans({ q: "zzzz-nothing" }));
  await timeOf("Loans: names to offer", async () => `${(await borrowerNames(t.db)).length} names`);
  await timeOf("Home: not working count", async () => {
    const found = rows<{ n: number }>(
      await t.db.execute(sql`
        select count(*)::int as n from items i ${currentConditionJoin}
        where i.archived_at is null and i.lifecycle = 'active' and i.kind <> 'supply' and ${currentHasGroup(["functional_condition.not_working"])}`),
    );
    return `${found[0]!.n} not working`;
  });
  await timeOf("Home: every attention line", async () => `${(await attention(t.db, t.admin)).length} lines`);
} finally {
  await t.close();
}
