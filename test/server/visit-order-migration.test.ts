import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

/** Migration 0024 gives visits a place in their day in place of a time (#45). This runs it on a database that is in use. */

const db = env.OLD_DB;
const B = "happy-appliances";
const visit = (id: string, tech: string, date: string, start: string, status: string, created = 1) =>
  `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, work_notes, created_at, created_by) VALUES ('${id}', '${B}', 'j1', '${tech}', '${date}', '${start}', 90, '${status}', 'Note ${id}', ${created}, 'u1')`;
const INSERTS = [
  `INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES ('u1', '${B}', 'Owner', 'owner@example.co.za', 'office', 1, 1, 1), ('t1', '${B}', 'TechOne', 'one@example.co.za', 'technician', 0, 1, 1), ('t2', '${B}', 'TechTwo', 'two@example.co.za', 'technician', 0, 1, 1)`,
  `INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES ('p1', '${B}', 'person', 'Nandi Example', 1, 2)`,
  `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, warranty, appliance_type, reported_fault, created_at, created_by) VALUES ('j1', '${B}', 1001, 'In progress', 'p1', 'p1', '14 Kettle Lane', 'Milkwood', 0, 'Oven', 'Cold', 1, 'u1')`,
  visit("late", "t1", "2026-12-28", "13:00", "Scheduled"),
  visit("early", "t1", "2026-12-28", "08:00", "Done"),
  visit("middle", "t1", "2026-12-28", "10:30", "On my way"),
  visit("other", "t2", "2026-12-28", "09:00", "On site"),
  visit("copied2", "t2", "2026-12-29", "", "Scheduled", 2),
  visit("copied1", "t2", "2026-12-29", "", "Scheduled", 1),
  "INSERT INTO visit_stamp (id, visit_id, status, at) VALUES ('s1', 'early', 'Done', 5), ('s2', 'middle', 'On my way', 6)",
  "INSERT INTO visit_position (visit_id, lat, lng, at) VALUES ('middle', -34, 18, 6)",
  "INSERT INTO visit_part (id, business_id, visit_id, position, kind, part_number, description, quantity) VALUES ('w1', 'happy-appliances', 'early', 0, 'used', '000111', 'Seal', 1)",
];
type Row = Record<string, unknown>;
async function rows() {
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").all<{ name: string }>();
  const out: Record<string, Row[]> = {};
  for (const { name } of results) out[name] = (await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all<Row>()).results;
  return out;
}

it("keeps every visit, in the order people saw, and drops only the taps and places", async () => {
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0024"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch(INSERTS.map((sql) => db.prepare(sql)));
  const { visit_stamp, visit_position, ...before } = await rows();
  expect([visit_stamp!.length, visit_position!.length]).toEqual([2, 1]);

  await applyD1Migrations(db, all.slice(0, at + 1));

  const now: Record<string, [position: number, status: string]> = { late: [3, "Planned"], early: [1, "Done"], middle: [2, "Planned"], other: [1, "Planned"], copied2: [2, "Planned"], copied1: [1, "Planned"] };
  expect(await rows()).toEqual({ ...before, visit: before.visit!.map((v) => ({ ...v, position: now[v.id as string]![0], status: now[v.id as string]![1] })) });
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
});
