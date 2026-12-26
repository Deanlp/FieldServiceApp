import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

/** Migration 0026 hangs photos on their job (#48). This runs it on a database that is in use. */

const db = env.OLD_DB;
const B = "happy-appliances";
const visit = (id: string, job: string) =>
  `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, position, status, created_at, created_by) VALUES ('${id}', '${B}', '${job}', 't1', '2026-12-28', '', 0, 1, 'Planned', 1, 'u1')`;
const job = (id: string, number: number) =>
  `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, warranty, appliance_type, reported_fault, created_at, created_by) VALUES ('${id}', '${B}', ${number}, 'In progress', 'p1', 'p1', '14 Kettle Lane', 'Milkwood', 0, 'Oven', 'Cold', 1, 'u1')`;
const photo = (id: string, visit: string, at: number) =>
  `INSERT INTO visit_photo (id, business_id, visit_id, r2_key, content_type, size_bytes, uploaded_by, created_at) VALUES ('${id}', '${B}', '${visit}', 'visits/${visit}/${id}', 'image/jpeg', 100, 't1', ${at})`;
const INSERTS = [
  `INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES ('u1', '${B}', 'Owner', 'owner@example.co.za', 'office', 1, 1, 1), ('t1', '${B}', 'TechOne', 'one@example.co.za', 'technician', 0, 1, 1)`,
  `INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES ('p1', '${B}', 'person', 'Nandi Example', 1, 2)`,
  job("j1", 1001), job("j2", 1002), visit("v1", "j1"), visit("v2", "j2"),
  photo("ph1", "v1", 5), photo("ph2", "v1", 6), photo("ph3", "v2", 7),
];
type Row = Record<string, unknown>;
async function rows() {
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").all<{ name: string }>();
  const out: Record<string, Row[]> = {};
  for (const { name } of results) out[name] = (await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all<Row>()).results;
  return out;
}

it("keeps every record, and every photo with its job, its visit and who took it", async () => {
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0026"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch(INSERTS.map((sql) => db.prepare(sql)));
  const { visit_photo: photos, ...others } = await rows();
  expect(photos).toHaveLength(3);

  await applyD1Migrations(db, all.slice(0, at + 1));

  const jobs: Record<string, string> = { v1: "j1", v2: "j2" };
  expect(await rows()).toEqual({
    ...others,
    photo: photos!.map(({ uploaded_by, created_at, ...p }) => ({ ...p, job_id: jobs[p.visit_id as string], kind: null, kind_at: created_at, added_by: uploaded_by, added_at: created_at })),
  });
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
});
