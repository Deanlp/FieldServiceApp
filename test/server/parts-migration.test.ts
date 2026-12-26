import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

/** Migration 0031 makes one record of each part, from needed to fitted (#53). This runs it on a database that is in use. */

const db = env.OLD_DB;
const B = "happy-appliances";
const DAY = Date.parse("2026-12-28T00:00:00Z");
const visit = (id: string, position: number) =>
  `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, position, status, result, work_notes, created_at, created_by) VALUES ('${id}', '${B}', 'j1', 't1', '2026-12-28', '', 0, ${position}, 'Done', 'Parts needed', 'x', 1, 'u1')`;
const listed = (id: string, visit: string, kind: string, name: string, order: string | null = null, wrong: string | null = null) =>
  `INSERT INTO visit_part (id, business_id, visit_id, position, kind, part_number, description, quantity, part_order_id, wrong_order_id, item_id) VALUES ('${id}', '${B}', '${visit}', 0, '${kind}', '000111', '${name}', 2, ${order && `'${order}'`}, ${wrong && `'${wrong}'`}, ${id === "n1" ? "'i1'" : null})`;
const order = (id: string, name: string, arrived: number | null, at: number) =>
  `INSERT INTO part_order (id, business_id, job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, arrived_at, created_at, created_by) VALUES ('${id}', '${B}', 'j1', 'Demo Supplies', 'PO-000', '000111', '${name}', 2, '2026-12-01', '2027-01-04', ${arrived}, ${at}, 'u1')`;
const job = (id: string, number: number) =>
  `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, warranty, appliance_type, reported_fault, created_at, created_by) VALUES ('${id}', '${B}', ${number}, 'In progress', 'p1', 'p1', '14 Kettle Lane', 'Milkwood', 0, 'Oven', 'Cold', 1, 'u1')`;
const INSERTS = [
  `INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES ('u1', '${B}', 'Owner', 'owner@example.co.za', 'office', 1, 1, 1), ('t1', '${B}', 'TechOne', 'one@example.co.za', 'technician', 0, 1, 1)`,
  `INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES ('p1', '${B}', 'person', 'Nandi Example', 1, 2)`,
  job("j1", 1001), job("j2", 1002), job("j3", 1003),
  visit("v1", 1), visit("v2", 2), visit("v3", 3),
  // Needed, ordered and fitted. Then one that is only needed, one that only came, and one on its way.
  order("o1", "Element", 10, 5), listed("n1", "v1", "needed", "Element", "o1"), listed("u1", "v2", "used", "Element", "o1"),
  listed("n2", "v1", "needed", "Hinge"), order("o2", "Seal", 11, 6), order("o3", "Knob", null, 7), listed("u2", "v2", "used", "Fuse"),
  // Two wrong ones, and the third that is on its way.
  order("w1", "Board", 20, 12), order("w2", "Board 2", 21, 13), order("w3", "Board 3", null, 14), listed("x1", "v1", "needed", "Board", "w2", "w1"), listed("x2", "v2", "needed", "Board", "w3", "w2"),
  // A wrong one that nobody ordered again.
  order("w4", "Lamp", 22, 15), listed("x3", "v3", "needed", "Lamp", null, "w4"),
  `INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, part_status, hash, copied_at) VALUES ('j2', '${B}', 'b2', 'Parts Ordered', 'Ordered', 'h', 9), ('j3', '${B}', 'b3', 'Today', NULL, 'h', 9)`,
];
type Row = Record<string, unknown>;
async function rows() {
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").all<{ name: string }>();
  const out: Record<string, Row[]> = {};
  for (const { name } of results) out[name] = (await db.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all<Row>()).results;
  return out;
}

it("keeps every record, and makes one part of what was needed, ordered, wrong and fitted", async () => {
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0031"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch(INSERTS.map((sql) => db.prepare(sql)));
  const { visit_part: _needed, part_order: _ordered, job_bigin, ...before } = await rows();

  await applyD1Migrations(db, all.slice(0, at + 1));

  const { part, part_event, ...after } = await rows();
  expect(after).toEqual({ ...before, job_bigin: job_bigin!.map(({ part_status: _, ...b }) => b) });
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);

  const steps = (id: unknown) => part_event!.filter((e) => e.part_id === id).map((e) => [e.status, ...(e.wrong ? ["wrong"] : []), e.at, e.by_user, e.visit_id]);
  const events = Object.fromEntries(part!.map((p) => [p.description, [p.status, steps(p.id)]]));
  expect(events).toEqual({
    Element: ["Fitted", [["Needed", DAY, "t1", "v1"], ["Ordered", 5, "u1", null], ["Arrived", 10, "u1", null], ["Fitted", DAY, "t1", "v2"]]],
    Seal: ["Arrived", [["Ordered", 6, "u1", null], ["Arrived", 11, "u1", null]]],
    Knob: ["Ordered", [["Ordered", 7, "u1", null]]],
    "Board 3": ["Ordered", [
      ["Ordered", 12, "u1", null], ["Arrived", 20, "u1", null], ["Needed", "wrong", DAY, "t1", "v1"],
      ["Ordered", 13, "u1", null], ["Arrived", 21, "u1", null], ["Needed", "wrong", DAY, "t1", "v2"], ["Ordered", 14, "u1", null],
    ]],
    Lamp: ["Needed", [["Ordered", 15, "u1", null], ["Arrived", 22, "u1", null], ["Needed", "wrong", DAY, "t1", "v3"]]],
    Hinge: ["Needed", [["Needed", DAY, "t1", "v1"]]],
    Fuse: ["Fitted", [["Fitted", DAY, "t1", "v2"]]],
    "Parts from Bigin": ["Ordered", [["Ordered", 9, "u1", null]]],
  });
  expect(part!.find((p) => p.description === "Element")).toMatchObject({ job_id: "j1", part_number: "000111", quantity: 2, supplier: "Demo Supplies", order_number: "PO-000", expected_date: "2027-01-04", item_id: "i1" });
});
