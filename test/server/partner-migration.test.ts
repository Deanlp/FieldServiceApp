import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, it } from "vitest";

/** Migration 0018 makes partners a list of their own and rebuilds the job tables. This runs it over records of every kind. */

const db = env.OLD_DB;
const B = "happy-appliances";
const job = (n: number, partner: string | null, warranty: number, channel = "Partner") =>
  `('j${n}', '${B}', ${n}, 'To check', 'p1', 'o1', ${partner ? `'${partner}'` : "NULL"}, '14 Kettle Lane', 'Milkwood', '${channel}', '00005${n}', 'WO-${n}', ${warranty}, 'Oven', 'SMEG', 'MODEL', 'SN${n}', '2026-01-01', 'Not heating', 'Ignition', 'Repaired', 1, 1, 1, 1, 12.5, 'Note', ${n}, 'u1', 1, 5, 1, '2026-11-02')`;
const INSERTS = [
  `INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, created_at) VALUES ('u1', '${B}', 'Tech', 'tech@example.co.za', 'technician', 0, 1, 1)`,
  `INSERT INTO contact (id, business_id, kind, name, email, is_partner, created_at, updated_at) VALUES
    ('p1', '${B}', 'person', 'Nandi Example', 'nandi@example.co.za', 0, 1, 2), ('o1', '${B}', 'organisation', 'Made-up Partner', NULL, 1, 1, 2),
    ('o2', '${B}', 'organisation', 'azoza', NULL, 1, 1, 2), ('o3', '${B}', 'organisation', 'Unused Partner', NULL, 1, 1, 2), ('o4', '${B}', 'organisation', 'unused partner', NULL, 1, 1, 2)`,
  "INSERT INTO contact_phone VALUES ('p1', 0, '+27821234567', '0821234567')",
  "INSERT INTO contact_address VALUES ('p1', 0, '14 Kettle Lane', 'Milkwood')",
  `INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel, partner_reference, payer_reference, warranty, appliance_type, brand, model,
     serial_number, purchase_date, reported_fault, fault_category, outcome, ssc_closed_confirmed, spares_returned, exchange, unit_returned, extras_amount, extras_note, created_at, created_by,
     fee_before_visit, fee_paid_at, in_workshop, closed_on)
   VALUES ${[job(1, "o1", 1), job(2, "o2", 0), job(3, null, 1, "Repeat"), job(4, null, 0, "Google")].join(", ")}`,
  "INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind) VALUES ('e1', 'j1', 1, 'u1', NULL, 'New', NULL, 'status'), ('e2', 'j1', 2, 'u1', 'New', 'New', 'Visit booked', 'visit')",
  `INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, work_notes, outbound_km, return_km, round_trip_km, km_source, km_set_by, km_set_at, km_method, km_error, km_attempts, km_next_attempt_at, created_at, created_by)
   VALUES ('v1', '${B}', 'j1', 'u1', '2026-11-02', '08:00', 60, 'Done', 'Tested', 1, 2, 3, 'office', 'u1', 4, 'typed', 'x', 5, 6, 7, 'u1')`,
  "INSERT INTO visit_stamp VALUES ('s1', 'v1', 'Done', 5, -34.5, 18.5, 9)",
  "INSERT INTO visit_position VALUES ('v1', -34.5, 18.5, 9, 6)",
  `INSERT INTO part_order (id, business_id, job_id, supplier, supplier_ref, part_number, description, quantity, order_date, expected_date, arrived_at, created_at, created_by) VALUES ('po1', '${B}', 'j1', 'Supplier', 'REF', '000111', 'Seal', 2, '2026-11-02', '2026-11-05', 3, 1, 'u1')`,
  `INSERT INTO visit_part (id, business_id, visit_id, kind, position, part_number, description, quantity, part_order_id, item_id, unit_price) VALUES ('vp1', '${B}', 'v1', 'needed', 0, '000111', 'Seal', 2, 'po1', 'i1', 10.5)`,
  `INSERT INTO visit_photo (id, business_id, visit_id, r2_key, content_type, size_bytes, uploaded_by, created_at) VALUES ('ph1', '${B}', 'v1', 'visits/v1/ph1', 'image/jpeg', 100, 'u1', 1)`,
];

type Row = Record<string, unknown>;
const names = async (type: "table" | "index") =>
  (await db.prepare("SELECT name FROM sqlite_master WHERE type = ? AND sql IS NOT NULL AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").bind(type).all<{ name: string }>()).results.map((t) => t.name);
async function rows() {
  const out: Record<string, Row[]> = {};
  for (const t of await names("table")) out[t] = (await db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all<Row>()).results;
  return out;
}

it("keeps every record, and gives each job its partner from the new list", async () => {
  const all = env.TEST_MIGRATIONS;
  const at = all.findIndex((m) => m.name.startsWith("0018"));
  await applyD1Migrations(db, all.slice(0, at));
  await db.batch(INSERTS.map((sql) => db.prepare(sql)));
  const [before, indexes] = [await rows(), await names("index")];

  await applyD1Migrations(db, all.slice(0, at + 1));

  const { partner, ...after } = await rows();
  const flags = (partner as Row[]).map((p) => [p.id, p.name, p.active, p.shows_release_form, p.joins_smeg_claim]);
  expect(flags).toEqual([
    ["smeg", "SMEG", 1, 0, 1],
    ["azoza", "Azoza", 1, 1, 0],
    ["hirschs", "Hirschs", 1, 0, 0],
    ["o1", "Made-up Partner", 1, 0, 1], // had a warranty job, which joined the claim until now
    ["o3", "Unused Partner", 1, 0, 0],
  ]);
  const PARTNER: Record<string, string | null> = { j1: "o1", j2: "azoza", j3: "smeg", j4: null };
  const expected = {
    ...before,
    contact: before.contact!.map(({ is_partner: _, ...c }) => c),
    job: before.job!.map((j) => ({ ...j, partner_id: PARTNER[j.id as string] })),
  };
  expect(Object.keys(after)).toEqual(Object.keys(expected));
  for (const [table, held] of Object.entries(expected)) expect([table, after[table]]).toEqual([table, held]);

  expect(await names("index")).toEqual(indexes);
  expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
  expect((await db.prepare("SELECT name FROM sqlite_master WHERE sql LIKE '%old\\_%' ESCAPE '\\' OR sql LIKE '%job\\_partner%' ESCAPE '\\'").all()).results).toEqual([]);
  await expect(db.prepare("DELETE FROM partner WHERE id = 'azoza'").run()).rejects.toThrow(/FOREIGN KEY/);
});
