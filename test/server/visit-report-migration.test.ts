import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

/** Migration 0025 gives visits a result, and links fitted parts to their order (#47). This runs it on a database that is in use. */

const db = env.OLD_DB;
const B = "happy-appliances";
const visit = (id: string, status: string) =>
  `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, position, status, work_notes, created_at, created_by) VALUES ('${id}', '${B}', 'j1', 't1', '2026-12-28', '', 0, 1, '${status}', 'Note ${id}', 1, 'u1')`;
const part = (id: string, visit: string, kind: string, number: string) =>
  `INSERT INTO visit_part (id, business_id, visit_id, position, kind, part_number, description, quantity) VALUES ('${id}', '${B}', '${visit}', 0, '${kind}', '${number}', 'Seal', 1)`;
const order = (id: string, number: string, arrived: string) =>
  `INSERT INTO part_order (id, business_id, job_id, supplier, part_number, description, quantity, order_date, arrived_at, created_at, created_by) VALUES ('${id}', '${B}', 'j1', 'Demo Supplies', '${number}', 'Seal', 1, '2026-12-01', ${arrived}, 1, 'u1')`;
const INSERTS = [
  `INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES ('u1', '${B}', 'Owner', 'owner@example.co.za', 'office', 1, 1, 1), ('t1', '${B}', 'TechOne', 'one@example.co.za', 'technician', 0, 1, 1)`,
  `INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES ('p1', '${B}', 'person', 'Nandi Example', 1, 2)`,
  `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, warranty, appliance_type, reported_fault, created_at, created_by) VALUES ('j1', '${B}', 1001, 'In progress', 'p1', 'p1', '14 Kettle Lane', 'Milkwood', 0, 'Oven', 'Cold', 1, 'u1')`,
  visit("needs", "Done"), visit("fitted", "Done"), visit("planned", "Planned"), visit("copied", "Done"),
  `INSERT INTO visit_bigin (visit_id, business_id, bigin_id, hash, copied_at) VALUES ('copied', '${B}', 'b1', '', 0)`,
  order("o1", "000111", "5"), order("o2", "000222", "NULL"),
  part("n1", "needs", "needed", "000111"), part("u1", "fitted", "used", "000111"), part("u2", "fitted", "used", "000222"), part("u3", "fitted", "used", "000333"),
];
type Row = Record<string, unknown>;
async function rows() {
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").all<{ name: string }>();
  const out: Record<string, Row[]> = {};
  for (const { name } of results) out[name] = (await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all<Row>()).results;
  return out;
}

it("keeps every record, says how each visit ended, and links what was fitted", async () => {
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0025"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch(INSERTS.map((sql) => db.prepare(sql)));
  const before = await rows();

  await applyD1Migrations(db, all.slice(0, at + 1));

  const result: Record<string, string | null> = { needs: "Parts needed", fitted: "Finished", planned: null, copied: null };
  const fitted: Record<string, string | null> = { n1: null, u1: "o1", u2: null, u3: null };
  expect(await rows()).toEqual({
    ...before,
    job: before.job!.map((j) => ({ ...j, look_at: null })),
    visit: before.visit!.map((v) => ({ ...v, result: result[v.id as string], report_id: null, job_moved: 1 })),
    visit_part: before.visit_part!.map((p) => ({ ...p, part_order_id: fitted[p.id as string], wrong_order_id: null })),
    visit_before: [],
  });
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
});
