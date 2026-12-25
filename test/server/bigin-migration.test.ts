import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

/** Migrations 0020 and 0021 make room for what comes from Bigin. This runs them on a database that is in use. */

const db = env.OLD_DB;
const B = "happy-appliances";
const INSERTS = [
  `INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES ('u1', '${B}', 'Owner', 'owner@example.co.za', 'office', 1, 1, 1)`,
  "INSERT INTO user_session (token_hash, user_id, created_at, expires_at) VALUES ('hash', 'u1', 1, 9)",
  `INSERT INTO contact (id, business_id, kind, name, email, created_at, updated_at) VALUES ('p1', '${B}', 'person', 'Nandi Example', 'nandi@example.co.za', 1, 2), ('o1', '${B}', 'organisation', 'Milkwood Rentals', NULL, 1, 2)`,
  "INSERT INTO contact_phone (contact_id, position, e164, national) VALUES ('p1', 0, '+27821234567', '0821234567'), ('p1', 1, '+27215550101', '0215550101'), ('o1', 0, '+27215550102', '0215550102')",
  "INSERT INTO contact_address VALUES ('p1', 0, '14 Kettle Lane', 'Milkwood')",
  "INSERT INTO contact_sync (contact_id, system, status) VALUES ('p1', 'zoho_books', 'ok')",
  `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, warranty, appliance_type, reported_fault, created_at, created_by) VALUES ('j1', '${B}', 1001, 'To book', 'p1', 'o1', '14 Kettle Lane', 'Milkwood', 0, 'Oven', 'Cold', 1, 'u1')`,
  "INSERT INTO job_event (id, job_id, at, by_user, to_status) VALUES ('e1', 'j1', 1, 'u1', 'To book')",
  `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, created_at, created_by) VALUES ('v1', '${B}', 'j1', 'u1', '2026-12-28', '08:00', 120, 1, 'u1')`,
];
type Row = Record<string, unknown>;
async function rows() {
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").all<{ name: string }>();
  const out: Record<string, Row[]> = {};
  for (const { name } of results) out[name] = (await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all<Row>()).results;
  return out;
}

it("keep the login and every record", async () => {
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0020"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch(INSERTS.map((sql) => db.prepare(sql)));
  const before = await rows();

  await applyD1Migrations(db, all.slice(0, at + 1));

  const expected = {
    ...before,
    contact: before.contact!.map((c) => ({ ...c, notes: null })),
    contact_phone: before.contact_phone!.map((p) => ({ ...p, as_typed: null })),
    contact_company: [], contact_bigin: [], bigin_run: [], bigin_note: [], bigin_seen: [],
  };
  expect(await rows()).toEqual(expected);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  // A number is either valid or as typed, never both and never neither.
  for (const [e164, typed] of [["+27821234567", "x"], [null, null]]) {
    await expect(db.prepare("INSERT INTO contact_phone VALUES ('o1', 5, ?, ?, '')").bind(e164, typed).run()).rejects.toThrow(/CHECK/);
  }
  await expect(db.prepare(`INSERT INTO contact_company VALUES ('p1', '${B}', 'nobody')`).run()).rejects.toThrow(/FOREIGN KEY/);

  // 0021: jobs and visits (#39).
  await db.batch([
    db.prepare(`INSERT INTO bigin_run (id, business_id, trial, module, started_at) VALUES ('r1', '${B}', 1, 'Contacts', 1)`),
    db.prepare(`INSERT INTO bigin_note VALUES ('${B}', 1, 'Contacts', 'b1', 'match', 'Nandi', 'x')`),
    // The owner had added "Other" to the list already, in capitals.
    db.prepare(`INSERT INTO picklist_item (business_id, list, value, position) VALUES ('${B}', 'appliance_type', 'OTHER', 99)`),
  ]);
  const then = await rows();
  await applyD1Migrations(db, all.slice(0, at + 2));
  const now = await rows();
  expect(now).toEqual({
    ...then,
    app_user: then.app_user!.map((u) => ({ ...u, is_system: 0 })),
    bigin_run: then.bigin_run!.map((r) => ({ ...r, jobs: 0, visits: 0, removed: 0 })),
    picklist_item: [...then.picklist_item!, ...["Electric oven / hob", "Gas oven / hob"].map((value, i) => ({ business_id: B, list: "appliance_type", value, position: 100 + i }))],
    job_bigin: [], visit_bigin: [],
  });
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  await expect(db.prepare(`INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, part_status, hash, copied_at) VALUES ('j1', '${B}', 'x', 'Doing', 'Lost', '', 0)`).run()).rejects.toThrow(/CHECK/);
});
