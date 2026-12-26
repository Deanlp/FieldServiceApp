import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { MOST } from "../../src/worker/test-records";
import { harness } from "../support/auth";

/** Clearing the test records once, before real ones come in (#100, ADR 0032). Everybody is made up. */

const B = "happy-appliances";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const sql = (text: string, ...values: unknown[]) => env.DB.prepare(text).bind(...values).run();
const count = async (from: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${from}`).first<{ n: number }>())!.n;
const files = async () => (await env.PHOTOS.list()).objects.map((o) => o.key).sort();
/** Every table with something of a client in it. */
const OF_CLIENTS = [
  "job", "contact", "visit", "photo", "todo", "part", "part_event", "client_message", "job_event", "contact_event", "contact_phone", "contact_address", "contact_company",
  "job_assigned", "book_number", "visit_before", "job_checked", "contact_sync",
];
/** What stays: logins, settings and lists, and what can only be there once nothing can be cleared any more. */
const STAYS = [
  "app_user", "app_setting", "business", "partner", "picklist_item", "ledger_item", "user_session", "sign_in_code", "sign_in_try", "oauth_token", "job_reader_use", "reader_trial", "deleted_jobs", "clean_up", "clean_up_item",
  "contact_bigin", "job_bigin", "visit_bigin", "bigin_run", "bigin_note", "bigin_seen", "bigin_file", "bigin_backup", "bigin_backup_list", "bigin_switch",
];
const all = async () => Object.fromEntries(await Promise.all(OF_CLIENTS.map(async (t) => [t, await count(t)] as const)));

async function setup() {
  const left = await files(); // files outlive a test
  if (left.length > 0) await env.PHOTOS.delete(left);
  const h = harness();
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const ok = async (method: string, path: string, body?: unknown) => {
    const res = await call(method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const tech = (await ok("POST", "/users", { name: "Tumi", email: "tumi@example.co.za", role: "technician" })).id as string;
  const other = (await ok("POST", "/users", { name: "Themba", email: "themba@example.co.za", role: "technician" })).id as string;
  let phone = 5550100;
  const person = async (name: string, kind = "person") =>
    (await ok("POST", "/contacts", { kind, name, phones: [`082${phone++}`], addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] })).contact.id as string;
  /** A job with something of every kind on it. */
  const job = async (who: string) => {
    const j = await ok("POST", "/jobs", { customerId: who, payerId: who, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, appliance: { type: "Oven", serialNumber: "0000604" }, reportedFault: "Cold", feeBeforeVisit: false });
    const visit = (await ok("POST", `/jobs/${j.id}/visits`, { technicianId: other, date: "2026-11-02" })).id as string;
    await ok("PATCH", `/visits/${visit}`, { technicianId: tech });
    await ok("PUT", `/visits/${visit}/close-out`, { result: "Parts needed", workNotes: "Needs an element", partsNeeded: [{ partNumber: "", description: "Element" }] });
    await ok("POST", `/jobs/${j.id}/books`, { kind: "Invoice", number: `INV-${j.number}` });
    await ok("PUT", `/jobs/${j.id}/assigned`, { who: tech });
    await ok("POST", "/todos", { what: "Ring them", who: tech, job: j.id });
    await ok("POST", `/jobs/${j.id}/messages`, { kind: "booked", to: "atAddress", text: "See you soon" });
    await h.callRaw("PUT", `/api/jobs/${j.id}/photos/${crypto.randomUUID()}?kind=plate`, JPEG, { "content-type": "image/jpeg" }, owner);
    return { id: j.id as string, number: j.number as number, visit };
  };
  const view = () => ok("GET", "/test-records");
  const clear = async (body: object = {}) => call("POST", "/test-records/clear", { seen: (await view()).seen, allMadeUp: true, ...body });
  return { h, owner, call, ok, tech, person, job, view, clear };
}

/** An app with two jobs, a company, and a to-do that is on no job. */
async function tried() {
  const t = await setup();
  const nandi = await t.person("Nandi Example");
  const company = await t.person("Example Letting", "organisation");
  await t.ok("PATCH", `/contacts/${nandi}`, { kind: "person", name: "Nandi Example", phones: ["0825550100"], companyId: company });
  const jobs = [await t.job(nandi), await t.job(await t.person("Pieter Example"))];
  await t.ok("POST", "/todos", { what: "Hand in the van's papers", who: t.tech });
  return { ...t, nandi, jobs };
}
/** Nothing went: not a record, and not a photo. */
async function nothingGoes(t: Awaited<ReturnType<typeof tried>>, error: string, body: object = {}, status = 409) {
  const before = [await all(), await files()];
  const res = await t.clear(body);
  expect([res.status, res.body]).toEqual([status, { error }]);
  expect([await all(), await files()]).toEqual(before);
}

describe("clearing the test records", () => {
  it("this test knows every table, so a new one has to be sorted: does it go, or does it stay?", async () => {
    const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite%' AND name NOT LIKE '\\_cf%' ESCAPE '\\' AND name != 'd1_migrations'").all<{ name: string }>();
    expect(results.map((r) => r.name).sort()).toEqual([...OF_CLIENTS, ...STAYS].sort());
  });

  it("takes every job and contact with everything on them, also from the photo storage, and keeps logins and settings", async () => {
    const t = await tried();
    await t.ok("PATCH", "/settings", { messageName: "Made-up Repairs", fee: "R123", coverPeriod: "3 days" });
    for (const [table, n] of Object.entries(await all())) if (!["job_checked", "contact_sync"].includes(table)) expect([table, n > 0]).toEqual([table, true]);
    const kept = ["app_user", "user_session", "partner", "picklist_item", "business"];
    const before = await Promise.all(kept.map(count));

    const view = await t.view();
    expect(view).toMatchObject({
      closed: null, cleared: null, photos: 2, todos: 3, messages: 2,
      jobs: [{ number: 90001, name: "Nandi Example", what: "Oven" }, { number: 90002, name: "Pieter Example", what: "Oven" }],
      contacts: [{ name: "Example Letting", company: true }, { name: "Nandi Example", company: false }, { name: "Pieter Example", company: false }],
    });
    expect((await files()).length).toBe(2);
    const res = await t.clear();
    expect(res.body).toMatchObject({ closed: "cleared", cleared: { by: "Owner", jobs: 2, contacts: 3, photos: 2 }, jobs: [], contacts: [], seen: null });

    expect(await all()).toEqual(Object.fromEntries(OF_CLIENTS.map((table) => [table, 0])));
    expect(await files()).toEqual([]);
    expect(await Promise.all(kept.map(count))).toEqual(before);
    expect(await t.ok("GET", "/settings")).toMatchObject({ messageName: "Made-up Repairs", coverPeriod: "3 days" });
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);
    expect((await t.job(await t.person("Zanele Example"))).number).toBe(90001);
  });

  it("works once: what is added afterwards can never be cleared", async () => {
    const t = await tried();
    const old = (await t.view()).seen;
    expect((await t.clear()).status).toBe(200);
    await t.job(await t.person("Zanele Example"));
    expect(await t.view()).toMatchObject({ closed: "cleared", jobs: [], seen: null });
    await nothingGoes(t, "closed_cleared");
    await nothingGoes(t, "closed_cleared", { seen: old });
  });

  it.each<[string, string, string, unknown[]]>([
    ["the copy from Bigin is on", "closed_bigin", "INSERT INTO app_setting (business_id, key, value) VALUES (?, 'bigin_copy_on', '1')", [B]],
    ["the copy from Bigin has run", "closed_bigin", "INSERT INTO bigin_run (id, business_id, trial, module, started_at) VALUES ('r1', ?, 0, 'Accounts', 1)", [B]],
    ["a contact is from Bigin", "closed_bigin", "INSERT INTO contact_bigin (contact_id, business_id, module, bigin_id, hash, copied_at) SELECT id, ?, 'Contacts', '0001', '', 1 FROM contact LIMIT 1", [B]],
    ["a job is from Bigin", "closed_bigin", "INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, hash, copied_at) SELECT id, ?, '0002', 'Doing', '', 1 FROM job LIMIT 1", [B]],
    ["the business has switched", "closed_bigin", "INSERT INTO bigin_switch (business_id, highest, switched_at) VALUES (?, 9000, 1)", [B]],
    ["a number was read from Zoho Books", "closed_books", "UPDATE book_number SET zoho_id = 'made-up-' || id WHERE business_id = ?", [B]],
    ["a contact is in Zoho Books", "closed_books", "INSERT INTO contact_sync (contact_id, system, external_id, status) SELECT id, 'zoho_books', '0004', 'ok' FROM contact WHERE business_id = ? LIMIT 1", [B]],
  ])("never works when %s", async (_, error, text, values) => {
    const t = await tried();
    const { seen } = await t.view();
    await sql(text, ...values);
    expect(await t.view()).toMatchObject({ closed: error.slice(7), jobs: [], contacts: [], seen: null });
    await nothingGoes(t, error);
    await nothingGoes(t, error, { seen });
  });

  it("still works after only a check of Bigin, which adds nothing", async () => {
    const t = await tried();
    await sql("INSERT INTO bigin_run (id, business_id, trial, module, started_at) VALUES ('r1', ?, 1, 'Accounts', 1)", B);
    expect((await t.clear()).status).toBe(200);
  });

  it("never works when there is more than anybody makes for a try-out", async () => {
    const t = await tried();
    const more = (n: number) =>
      sql("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?2) INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) SELECT 'c' || i, ?1, 'person', 'Example ' || i, 1, 1 FROM n", B, n);
    await more(MOST.contacts - 2);
    await nothingGoes(t, "closed_too_many");
    await sql("DELETE FROM contact WHERE id = 'c1'");
    expect((await t.view()).closed).toBeNull();
    await sql(`WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1) INSERT INTO job (id, business_id, number, customer_id, payer_id, status, service_line, service_suburb, appliance_type, reported_fault, warranty, created_by, created_at)
      SELECT 'j' || i, j.business_id, 91000 + i, j.customer_id, j.payer_id, j.status, '', '', 'Oven', '', 0, j.created_by, 1 FROM n JOIN job j ON j.number = 90001`, MOST.jobs - 1);
    await nothingGoes(t, "closed_too_many");
  });

  it("only takes the list that the owner saw, and only when they say that all of it is made up", async () => {
    const t = await tried();
    const { seen } = await t.view();
    await nothingGoes(t, "say_all_made_up", { allMadeUp: false }, 400);
    await nothingGoes(t, "changed_meanwhile", { seen: null });
    await nothingGoes(t, "changed_meanwhile", { seen: "another" });
    await t.ok("PATCH", `/contacts/${t.nandi}`, { kind: "person", name: "Somebody Real" });
    await nothingGoes(t, "changed_meanwhile", { seen });
    const next = (await t.view()).seen;
    await t.person("Somebody New");
    await nothingGoes(t, "changed_meanwhile", { seen: next });
    const { seen: again } = await t.view();
    await t.ok("POST", "/todos", { what: "Something else", who: t.tech });
    await nothingGoes(t, "changed_meanwhile", { seen: again });
  });

  it("deletes no record when something real comes in at the last moment", async () => {
    const t = await tried();
    const before = await all();
    const { seen } = await t.view();
    // Just after the last look, while the photos are being deleted.
    const late = Object.create(env.PHOTOS, { delete: { value: async () => void (await sql("INSERT INTO bigin_run (id, business_id, trial, module, started_at) VALUES ('r1', ?, 0, 'Accounts', 1)", B)) } }) as R2Bucket;
    const res = await t.h.app.fetch(
      new Request("https://app.test/api/test-records/clear", { method: "POST", headers: { cookie: t.owner, "content-type": "application/json" }, body: JSON.stringify({ seen, allMadeUp: true }) }),
      { ...env, PHOTOS: late },
    );
    expect([res.status, await res.json()]).toEqual([409, { error: "changed_meanwhile" }]);
    expect(await all()).toEqual(before);
    expect(await count("app_setting WHERE key = 'test_records_cleared'")).toBe(0);
  });

  it("can be done again after the photo storage was away", async () => {
    const t = await tried();
    const before = await all();
    const { seen } = await t.view();
    const away = Object.create(env.PHOTOS, { delete: { value: async () => { throw new Error("away"); } } }) as R2Bucket;
    const res = await t.h.app.fetch(
      new Request("https://app.test/api/test-records/clear", { method: "POST", headers: { cookie: t.owner, "content-type": "application/json" }, body: JSON.stringify({ seen, allMadeUp: true }) }),
      { ...env, PHOTOS: away },
    );
    expect(res.status).toBe(500);
    expect(await all()).toEqual(before);
    expect((await t.clear()).status).toBe(200);
    expect(await files()).toEqual([]);
  });

  it("leaves another business alone", async () => {
    const t = await tried();
    await sql("INSERT INTO business (id, name, message_name, created_at) VALUES ('other', 'Other Repairs', 'Other', 9e15)");
    await sql("INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES ('theirs', 'other', 'person', 'Theirs Example', 1, 1)");
    await sql("INSERT INTO app_setting (business_id, key, value) VALUES ('other', 'test_records_cleared', '{}')");
    expect((await t.view()).contacts.map((c: { name: string }) => c.name)).not.toContain("Theirs Example");
    expect((await t.clear()).status).toBe(200);
    expect(await count("contact")).toBe(1);
  });

  it("is only for the owner, and has nothing to do in an empty app", async () => {
    const t = await setup();
    expect(await t.view()).toMatchObject({ closed: null, jobs: [], contacts: [] });
    expect((await t.clear()).body).toEqual({ error: "nothing_to_clear" });
    await t.ok("POST", "/users", { name: "Office", email: "office@example.co.za", role: "office" });
    for (const email of ["office@example.co.za", "tumi@example.co.za"]) {
      const cookie = await t.h.signIn(email);
      expect((await t.call("GET", "/test-records", undefined, cookie)).status).toBe(403);
      expect((await t.call("POST", "/test-records/clear", { allMadeUp: true }, cookie)).status).toBe(403);
    }
  });

  it("answers a report that was still on a phone clearly, and signs nobody out", async () => {
    const t = await tried();
    const phone = await t.h.signIn("tumi@example.co.za");
    expect((await t.clear()).status).toBe(200);
    const late = await t.call("POST", `/my/visits/${t.jobs[0]!.visit}/close-out`, { id: crypto.randomUUID(), date: "2026-11-02", result: "Finished", workNotes: "Late" }, phone);
    expect([late.status, late.body.error]).toEqual([404, "not_found"]);
    expect((await t.call("GET", "/my/todos", undefined, phone)).status).toBe(200);
  });

  it("the copy from Bigin reminds the owner for as long as it can still be done", async () => {
    const t = await setup();
    const h = harness({ biginCopy: true });
    const reminds = async () => (await h.call("GET", "/api/bigin-copy", undefined, t.owner)).body.testRecords;
    expect(await reminds()).toBe(false);
    await t.person("Nandi Example");
    expect(await reminds()).toBe(true);
    await t.clear();
    await t.person("Zanele Example");
    expect(await reminds()).toBe(false);
  });
});
