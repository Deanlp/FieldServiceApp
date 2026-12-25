import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";

/** Migration 0016 rebuilds every table. This runs it over a database that already holds a record of every kind. */

const db = env.OLD_DB;
const INSERTS = `
INSERT INTO app_user VALUES ('u1', 'Owner', 'owner@example.co.za', 'office', 1, 1, 1), ('u2', 'Tech', 'tech@example.co.za', 'technician', 0, 0, 2)
INSERT INTO sign_in_code VALUES ('c1', 'u1', 'hash', 1, 2, NULL, 3)
INSERT INTO user_session VALUES ('t1', 'u1', 1, 9), ('t2', 'u2', 1, 9)
INSERT INTO contact VALUES ('p1', 'person', 'Nandi Example', 'nandi@example.co.za', 0, 1, 2), ('o1', 'organisation', 'Made-up Partner', NULL, 1, 1, 2)
INSERT INTO contact_phone VALUES ('p1', 0, '+27821234567', '0821234567'), ('p1', 1, '+27215550199', '0215550199'), ('o1', 0, '+27215550100', '0215550100')
INSERT INTO contact_address VALUES ('p1', 0, '14 Kettle Lane', 'Milkwood')
INSERT INTO contact_sync (contact_id, system, external_id, status, external_module) VALUES ('p1', 'bigin', 'b1', 'ok', 'Contacts')
INSERT INTO job (id, number, status, customer_id, payer_id, partner_id, service_line, service_suburb, lead_channel, warranty, appliance_type, reported_fault, created_at, created_by, outcome, extras_amount, extras_note) VALUES ('j1', 1001, 'Awaiting parts', 'p1', 'p1', 'o1', '14 Kettle Lane', 'Milkwood', 'Partner', 1, 'Oven', 'Not heating', 1, 'u1', NULL, 12.5, 'Note'), ('j2', 1002, 'Closed', 'p1', 'o1', NULL, '14 Kettle Lane', 'Milkwood', 'Repeat', 0, 'Hob', 'Sparks', 2, 'u1', 'Repaired', 0, NULL)
INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind) VALUES ('e1', 'j1', 1, 'u1', NULL, 'New', NULL, 'status'), ('e2', 'j1', 2, 'u1', 'New', 'New', 'Visit booked', 'visit')
INSERT INTO visit (id, job_id, technician_id, date, start_time, duration_minutes, status, created_at, created_by, work_notes, round_trip_km, km_source, km_set_by) VALUES ('v1', 'j1', 'u2', '2026-11-02', '08:00', 60, 'Done', 1, 'u1', 'Tested', 25.1, 'office', 'u1'), ('v2', 'j1', 'u2', '2026-11-03', '08:00', 60, 'On my way', 1, 'u1', NULL, NULL, NULL, NULL)
INSERT INTO visit_stamp VALUES ('s1', 'v1', 'Done', 5, -34.5, 18.5, 9)
INSERT INTO visit_position VALUES ('v2', -34.5, 18.5, 9, 6)
INSERT INTO part_order VALUES ('po1', 'j1', 'Supplier', 'REF', '000111', 'Seal', 2, '2026-11-02', NULL, NULL, 1, 'u1')
INSERT INTO visit_part VALUES ('vp1', 'v1', 'needed', 0, '000111', 'Seal', 2, 'po1', 'i1', 10.5), ('vp2', 'v1', 'used', 0, '000112', 'Hinge', 1, NULL, NULL, NULL)
INSERT INTO visit_photo VALUES ('ph1', 'v1', 'visits/v1/ph1', 'image/jpeg', 100, 'u2', 1)
INSERT INTO picklist_item VALUES ('brand', 'Made-up brand', 11)
INSERT INTO app_setting VALUES ('base_address', '5 Beacon Hill')
INSERT INTO ledger_item VALUES ('i1', '000111', 'Seal', NULL, 10.5, 'pcs', 1)
INSERT INTO sign_in_try VALUES ('unknown', 1, 2)
INSERT INTO oauth_token VALUES ('bigin', 'made-up', 'https://api.example', 1)
`.trim().split("\n");

async function tables() {
  const { results } = await db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' AND name != 'd1_migrations' ORDER BY name").all<{ name: string }>();
  return results.map((t) => t.name);
}
async function rows() {
  const out: Record<string, Record<string, unknown>[]> = {};
  for (const t of await tables()) out[t] = (await db.prepare(`SELECT * FROM "${t}" ORDER BY rowid`).all()).results;
  return out;
}
const indexes = async () => (await db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL ORDER BY name").all<{ name: string }>()).results.map((i) => i.name);

describe("migration 0016, over a database with records in it", () => {
  it("keeps every record as it was, and gives each the first business", async () => {
    const all = env.TEST_MIGRATIONS;
    const at = all.findIndex((m) => m.name.startsWith("0016"));
    await applyD1Migrations(db, all.slice(0, at));
    await db.batch(INSERTS.map((sql) => db.prepare(sql)));
    const before = await rows();
    const indexesBefore = await indexes();
    for (const [table, held] of Object.entries(before)) expect([table, held.length > 0]).toEqual([table, true]);

    await applyD1Migrations(db, all.slice(0, at + 1));

    const after = await rows();
    const { business, ...rest } = after;
    expect(business).toEqual([{ id: "happy-appliances", name: "Happy Appliances", message_name: "Happy Appliances", created_at: expect.any(Number) }]);
    expect(Object.keys(rest)).toEqual(Object.keys(before));
    const OWNED = ["app_setting", "app_user", "contact", "job", "ledger_item", "part_order", "picklist_item", "visit", "visit_part", "visit_photo"];
    for (const [table, held] of Object.entries(before)) {
      const kept = table === "app_setting" ? held.filter((r) => r.key !== "app_name") : held;
      const expected = OWNED.includes(table) ? kept.map((r) => ({ ...r, business_id: "happy-appliances" })) : kept;
      expect([table, rest[table]]).toEqual([table, expected]);
    }

    expect((await db.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
    const { results: schema } = await db.prepare("SELECT sql FROM sqlite_master WHERE sql LIKE '%old\\_%' ESCAPE '\\'").all();
    expect(schema).toEqual([]);
    for (const index of indexesBefore) expect(await indexes()).toContain(index);
    // The links still work: a contact with jobs can't go, and one without takes its phone numbers along.
    await expect(db.prepare("DELETE FROM contact WHERE id = 'p1'").run()).rejects.toThrow(/FOREIGN KEY/);
    await db.batch(["UPDATE job SET partner_id = NULL", "UPDATE job SET payer_id = 'p1'", "DELETE FROM contact WHERE id = 'o1'"].map((sql) => db.prepare(sql)));
    expect((await rows()).contact_phone!.map((r) => r.contact_id)).toEqual(["p1", "p1"]);
  });
});
