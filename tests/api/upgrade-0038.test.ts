import pg from "pg";
import { expect, test } from "vitest";
import { createBareDatabase, dropDatabase, runMigrations, uniqueDatabaseName } from "../../scripts/devdb";

test("upgrading keeps one-off names, old deliveries and app permissions", async () => {
  const name = uniqueDatabaseName("lr3_upgrade38");
  const urls = await createBareDatabase(name);
  const owner = new pg.Pool({ connectionString: urls.ownerUrl });
  try {
    await runMigrations(urls.ownerUrl, { upTo: "0037_labels_audits" });
    await owner.query(`
      with l as (insert into labs (number, code, name) values (1, 'L1', 'Lab') returning id),
      u as (insert into users (name) values ('Local') returning id),
      p as (insert into purchase_requests (lab_id, requester_id, description, quantity, supplier, status, approved_quantity, received_quantity)
        select l.id, u.id, 'Paper', 1, 'Original', 'received', 1, 1 from l, u returning id, requester_id)
      insert into purchase_receipts (request_id, received_by, quantity) select id, requester_id, 1 from p`);
    await runMigrations(urls.ownerUrl);
    expect((await owner.query(`select supplier, supplier_id, registered, invoice_number from purchase_requests p
      join purchase_receipts r on p.id = r.request_id`)).rows).toEqual([{ supplier: "Original", supplier_id: null, registered: [], invoice_number: null }]);
    expect((await owner.query(`select has_table_privilege('labreport_app','suppliers','DELETE') as del,
      has_table_privilege('labreport_app','purchase_receipts','UPDATE') as edit`)).rows[0]).toEqual({ del: false, edit: false });
  } finally {
    await owner.end();
    await dropDatabase(name);
  }
}, 240_000);
