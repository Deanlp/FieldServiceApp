import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { EVERY_15_MINUTES, NIGHTLY } from "../../src/worker/scheduled";
import { yearsBefore } from "../../src/worker/old-records";
import { harness } from "../support/auth";

/** Deleting old photos, jobs and contacts on time (#59, ADR 0031). Today is 2 November 2026, and everybody is made up. */

const B = "happy-appliances";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const YEARS = { jobs: 5, photos: 2, backup: 1 };
const sql = (text: string, ...values: unknown[]) => env.DB.prepare(text).bind(...values).run();
const count = async (from: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${from}`).first<{ n: number }>())!.n;
const files = async (prefix = "") => (await env.PHOTOS.list({ prefix })).objects.map((o) => o.key).sort();
const DAY = (day: string) => Date.parse(`${day}T10:00:00+02:00`);

async function setup({ features = {}, years = YEARS as typeof YEARS | null } = {}) {
  const left = await files(); // files outlive a test
  if (left.length > 0) await env.PHOTOS.delete(left);
  const h = harness({ oldRecords: true, ...features });
  let owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const ok = async (method: string, path: string, body?: unknown) => {
    const res = await call(method, path, body);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  if (years) await ok("PUT", "/old-records/years", years);
  const tech = (await ok("POST", "/users", { name: "Tumi", email: "tumi@example.co.za", role: "technician" })).id as string;
  let phone = 5550100;
  /** Somebody who was last changed here on a day long ago, unless it says otherwise. */
  const person = async (name: string, changed = "2015-01-01") => {
    const { contact } = await ok("POST", "/contacts", { kind: "person", name, phones: [`082${phone++}`], addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] });
    await sql("UPDATE contact SET updated_at = ?1, created_at = ?1 WHERE id = ?2", DAY(changed), contact.id);
    await sql("UPDATE contact_event SET at = ? WHERE contact_id = ?", DAY(changed), contact.id);
    return contact.id as string;
  };
  /** A job with something of every kind on it, closed on a day, or still open. */
  const job = async (who: string, closed: string | null, payer = who) => {
    const j = await ok("POST", "/jobs", { customerId: who, payerId: payer, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, appliance: { type: "Oven", serialNumber: "0000604" }, reportedFault: "Cold", feeBeforeVisit: false });
    const visit = (await ok("POST", `/jobs/${j.id}/visits`, { technicianId: tech, date: "2026-11-02" })).id;
    await ok("PUT", `/visits/${visit}/close-out`, { result: "Finished", workNotes: "New element", partsNeeded: [] });
    await ok("POST", `/jobs/${j.id}/parts`, { description: "Element" });
    await ok("POST", `/jobs/${j.id}/books`, { kind: "Invoice", number: `INV-${j.number}` });
    await ok("PUT", `/jobs/${j.id}/assigned`, { who: tech });
    const todo = (await ok("POST", "/todos", { what: "Ring them", who: tech, job: j.id })).id;
    await ok("PATCH", `/todos/${todo}`, { done: true });
    await ok("POST", `/jobs/${j.id}/messages`, { kind: "booked", to: "atAddress", text: "See you soon" });
    const photo = crypto.randomUUID();
    await h.callRaw("PUT", `/api/jobs/${j.id}/photos/${photo}?kind=plate`, JPEG, { "content-type": "image/jpeg" }, owner);
    if (closed) {
      await ok("POST", `/jobs/${j.id}/transition`, { to: "Closed", reason: "Cancelled" });
      await sql("UPDATE job SET closed_on = ? WHERE id = ?", closed, j.id);
    }
    return { id: j.id as string, number: j.number as number, visit: visit as string, photo };
  };
  const view = () => ok("GET", "/old-records");
  const make = () => ok("POST", "/old-records/list");
  const list = async (kind: string) => (await ok("GET", `/old-records/list?kind=${kind}`)).records;
  const approve = async () => {
    const { list: l } = await view();
    return call("POST", "/old-records/approve", { id: l.id, total: l.total });
  };
  const finish = async () => {
    for (let i = 0; i < 100; i++) if (!(await ok("POST", "/old-records/step")).more) return;
    throw new Error("It never finished");
  };
  const clean = async () => (await make(), await approve(), await finish());
  const signInAgain = async () => void (owner = await h.signIn("owner@example.co.za"));
  return { h, owner, signInAgain, call, ok, tech, person, job, view, make, list, approve, finish, clean };
}
const nothingBroken = async () => expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);

describe("before anything is deleted", () => {
  it("no list is made until the owner has said how long to keep things", async () => {
    const t = await setup({ years: null });
    await t.job(await t.person("Nandi Example"), "2010-01-01");
    expect(await t.view()).toMatchObject({ years: null, suggested: YEARS, list: null });
    expect((await t.call("POST", "/old-records/list")).body).toEqual({ error: "years_first" });
    await t.h.scheduled(NIGHTLY);
    await t.h.scheduled(EVERY_15_MINUTES);
    expect((await t.view()).list).toBeNull();
    for (const wrong of [{}, { ...YEARS, jobs: 0 }, { ...YEARS, jobs: 2.5 }, { ...YEARS, photos: "2" }, { ...YEARS, backup: 31 }]) expect((await t.call("PUT", "/old-records/years", wrong)).body).toEqual({ error: "invalid_years" });
    expect((await t.call("PUT", "/old-records/years", { ...YEARS, photos: 6 })).body).toEqual({ error: "photos_longer_than_jobs" });
    expect(await count("job")).toBe(1);
  });

  it("while the part is off, nothing is ever listed or deleted, also with an approved list from before", async () => {
    const t = await setup();
    await t.job(await t.person("Nandi Example"), "2010-01-01");
    await t.make();
    await t.approve();
    const off = harness({ oldRecords: false });
    for (let i = 0; i < 3; i++) {
      await off.scheduled(NIGHTLY);
      await off.scheduled(EVERY_15_MINUTES);
    }
    expect([await count("job"), await count("contact"), await count("photo"), (await files()).length]).toEqual([1, 1, 1, 1]);
  });

  it("a year ago is the same day, and a day earlier for 29 February", () => {
    expect([yearsBefore("2026-11-02", 5), yearsBefore("2028-02-29", 1), yearsBefore("2028-02-29", 4)]).toEqual(["2021-11-02", "2027-02-28", "2024-02-28"]);
  });
});

describe("the list", () => {
  it("holds what is just past each limit, and nothing that is just inside it, still open or not finished", async () => {
    const t = await setup();
    const [past, inside, photosPast, photosInside, open, busy] = [
      await t.job(await t.person("Past Example"), "2021-11-01"), await t.job(await t.person("Inside Example"), "2021-11-02"),
      await t.job(await t.person("Photos Example"), "2024-11-01"), await t.job(await t.person("Recent Example"), "2024-11-02"),
      await t.job(await t.person("Open Example"), null), await t.job(await t.person("Busy Example"), "2010-01-01"),
    ];
    // An open job, however old, and one with a to-do that nobody ticked off.
    await sql("UPDATE job SET created_at = 0 WHERE id = ?", open.id);
    await t.ok("POST", "/todos", { what: "Still something", who: t.tech, job: busy.id });
    expect(await t.make()).toMatchObject({ list: { total: 4, jobs: 1, photoJobs: 2, photos: 3, contacts: 1, backup: false, approvedAt: null } });
    expect(await t.list("job")).toEqual([{ id: past.id, job: `AR${past.number}`, name: "Past Example", what: "Oven", day: "2021-11-01", about: false, photos: 1 }]);
    expect((await t.list("photos")).map((j: any) => j.id)).toEqual([inside.id, photosPast.id]);
    expect((await t.list("contact")).map((c: any) => c.name)).toEqual(["Past Example"]);
    expect(photosInside.id).toBeTruthy();
    expect((await t.call("GET", "/old-records/list?kind=backup")).status).toBe(400);
    // Nothing goes without a yes, however often the schedule comes by.
    await t.h.scheduled(EVERY_15_MINUTES);
    await t.finish();
    expect([await count("job"), await count("photo"), await count("contact")]).toEqual([6, 6, 6]);
  });

  it("holds a contact only when no job, message or company needs it, and nobody changed it since", async () => {
    const t = await setup();
    const without = await t.person("Without Example");
    await t.person("Changed Example", "2021-11-03");
    const both = await t.person("Both Example");
    await t.job(both, "2010-01-01");
    await t.job(both, "2024-12-01");
    const payer = await t.person("Payer Example");
    await t.job(await t.person("Tenant Example"), "2010-01-01", payer);
    // Not on the job any more, but a message to them is in the history of one that stays.
    const messaged = await t.person("Messaged Example");
    const stays = await t.job(messaged, null);
    await t.ok("PATCH", `/jobs/${stays.id}`, { customerId: both, payerId: both });
    const company = (await t.ok("POST", "/contacts", { kind: "organisation", name: "Milkwood Rentals" })).contact.id;
    const member = await t.person("Member Example", "2025-01-01");
    await sql("UPDATE contact SET updated_at = 0 WHERE id = ?", company);
    await sql("UPDATE contact_event SET at = 0 WHERE contact_id = ?", company);
    await sql("INSERT INTO contact_company (contact_id, business_id, company_id) VALUES (?, ?, ?)", member, B, company);
    await t.make();
    expect((await t.list("contact")).map((c: any) => c.name)).toEqual(["Payer Example", "Tenant Example", "Without Example"]);
    expect(without).toBeTruthy();
  });

  it("leaving out a job keeps its contacts too, and a list that changed since isn't approved", async () => {
    const t = await setup();
    const [a, b] = [await t.job(await t.person("Nandi Example"), "2010-01-01"), await t.job(await t.person("Sipho Sample"), "2010-01-01")];
    const { list } = await t.make();
    expect(list.total).toBe(4);
    expect((await t.ok("POST", "/old-records/leave-out", { id: list.id, kind: "job", record: a.id })).list).toMatchObject({ total: 2, jobs: 1, contacts: 1 });
    for (const body of [{ id: list.id, total: 4 }, { id: "another", total: 2 }, {}]) expect((await t.call("POST", "/old-records/approve", body)).body).toEqual({ error: "changed_meanwhile" });
    await t.approve();
    await t.finish();
    expect((await t.call("GET", `/jobs/${a.id}`)).body.customer.name).toBe("Nandi Example");
    expect((await t.call("GET", `/jobs/${b.id}`)).status).toBe(404);
    // An empty list has nothing to approve.
    await t.ok("POST", "/old-records/list");
    const next = (await t.view()).list;
    await t.ok("POST", "/old-records/leave-out", { id: next.id, kind: "job", record: a.id });
    expect((await t.approve()).body).toEqual({ error: "changed_meanwhile" });
  });

  it("is made once a month, with a to-do for the owner, and takes the place of one that nobody approved", async () => {
    const t = await setup();
    await t.h.scheduled(NIGHTLY);
    expect(await t.view()).toMatchObject({ list: { total: 0 } });
    expect(await count("todo")).toBe(0);
    const { id } = await t.job(await t.person("Nandi Example"), "2010-01-01");
    await t.h.scheduled(NIGHTLY);
    expect((await t.view()).list.total).toBe(0); // this month's is made already
    t.h.deps.clock.advanceMinutes(29 * 24 * 60); // 1 December
    const first = async () => (await t.h.scheduled(NIGHTLY), await t.signInAgain(), (await t.view()).list);
    const december = await first();
    expect(december).toMatchObject({ total: 2, jobs: 1 });
    const owners = async () => (await env.DB.prepare("SELECT what FROM todo WHERE done_at IS NULL").all<{ what: string }>()).results.map((x) => x.what);
    expect(await owners()).toEqual(["Look at the old records that can be deleted, under Menu, Old records"]);
    expect((await first()).id).toBe(december.id);
    t.h.deps.clock.advanceMinutes(31 * 24 * 60);
    expect((await first()).id).not.toBe(december.id);
    expect(await owners()).toHaveLength(1);
    // Other years make the list wrong, so it goes.
    expect((await t.ok("PUT", "/old-records/years", { ...YEARS, jobs: 20 })).list).toBeNull();
    expect((await t.make()).list).toMatchObject({ jobs: 0, photoJobs: 1 });
    expect(id).toBeTruthy();
  });
});

describe("after the owner's yes", () => {
  it("a job goes with everything on it, and its photos are gone from the storage too", async () => {
    const t = await setup();
    const who = await t.person("Nandi Example");
    const [old, recent] = [await t.job(who, "2021-03-04"), await t.job(who, "2025-03-04")];
    await env.PHOTOS.put(`zoho-books/${B}/list.xlsx`, "x");
    expect((await files("jobs/")).length).toBe(2);
    await t.clean();
    expect(await files()).toEqual([expect.stringContaining(`jobs/${recent.id}/`)]);
    expect((await t.call("GET", `/photos/${old.photo}`)).status).toBe(404);
    for (const table of ["job", "visit", "part", "photo", "client_message", "book_number", "job_assigned", "todo"]) expect([table, await count(table)]).toEqual([table, 1]);
    expect(await count(`job_event WHERE job_id = '${old.id}'`)).toBe(0);
    expect((await t.call("GET", `/contacts/${who}`)).status).toBe(200);
    await nothingBroken();
    // What stays is a number, without a name.
    const view = await t.view();
    expect(view).toMatchObject({ list: null, before: [{ jobs: 1, photos: 1, contacts: 0, backup: false, by: "Owner" }], months: [{ month: "2021-03", jobs: 1 }] });
    expect(await count("clean_up_item")).toBe(0);
    for (const table of ["clean_up", "deleted_jobs"]) expect(JSON.stringify((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results)).not.toMatch(/Nandi|Kettle|0000604/);
  });

  it("photos go before their job does, and the job says so", async () => {
    const t = await setup();
    const { id } = await t.job(await t.person("Nandi Example"), "2024-01-01");
    await t.make();
    await t.approve();
    // One that a technician's phone sends now wasn't on the list.
    t.h.deps.clock.advanceMinutes(1);
    const late = crypto.randomUUID();
    await t.h.callRaw("PUT", `/api/jobs/${id}/photos/${late}?kind=fault`, JPEG, { "content-type": "image/jpeg" }, t.owner);
    await t.finish();
    expect((await t.ok("GET", `/jobs/${id}/photos`)).map((p: any) => p.id)).toEqual([late]);
    expect((await files()).length).toBe(1);
    expect((await t.ok("GET", `/jobs/${id}/timeline`)).at(-1)).toMatchObject({ kind: "photo", by: "Owner", note: "Photos deleted, because they were older than we keep them" });
  });

  it("looks once more just before: what was opened, changed or used again stays", async () => {
    const t = await setup();
    const people = [await t.person("Opened Example"), await t.person("Again Example"), await t.person("Edited Example"), await t.person("Gone Example")];
    const jobs = [];
    for (const who of people) jobs.push(await t.job(who, "2010-01-01"));
    await t.make();
    await t.approve();
    t.h.deps.clock.advanceMinutes(5);
    await t.ok("POST", `/jobs/${jobs[0]!.id}/transition`, { to: "To check", note: "It is cold again" });
    await t.job(people[1]!, null);
    const { id, kind, name, phones } = await t.ok("GET", `/contacts/${people[2]}`);
    await t.ok("PATCH", `/contacts/${id}`, { kind, name, phones, notes: "Rang again" });
    await t.finish();
    const names = (await env.DB.prepare("SELECT name FROM contact ORDER BY name").all<{ name: string }>()).results.map((c) => c.name);
    expect(names).toEqual(["Again Example", "Edited Example", "Opened Example"]);
    expect((await t.ok("GET", `/jobs/${jobs[0]!.id}`)).status).toBe("To check");
    expect((await t.ok("GET", `/jobs/${jobs[0]!.id}/photos`)).length).toBe(1);
    expect((await t.view()).before).toMatchObject([{ jobs: 3, contacts: 1 }]);
    await nothingBroken();
  });

  it("goes on by itself on the schedule, a few at a time, and after the storage was away", async () => {
    const t = await setup();
    const who = await t.person("Nandi Example");
    const { id } = await t.job(who, "2010-01-01");
    await env.DB.batch(
      Array.from({ length: 44 }, (_, i) =>
        env.DB.prepare("INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, warranty, appliance_type, reported_fault, created_at, created_by, closed_on) SELECT ?, business_id, ?, 'Closed', customer_id, payer_id, '', '', 0, 'Oven', 'Cold', 0, created_by, '2010-01-01' FROM job WHERE id = ?").bind(`old${i}`, 100 + i, id),
      ),
    );
    await t.make();
    await t.approve();
    for (const refused of ["list", "approve", "leave-out"]) expect((await t.call("POST", `/old-records/${refused}`)).body).toEqual({ error: "still_deleting" });
    expect((await t.call("PUT", "/old-records/years", YEARS)).body).toEqual({ error: "still_deleting" });
    const broken = new Proxy(env.PHOTOS, { get: (bucket, key) => (key === "delete" ? () => Promise.reject(new Error("away")) : Reflect.get(bucket, key).bind(bucket)) });
    const { cleanUpStep } = await import("../../src/worker/old-records");
    const { businessDb } = await import("../../src/worker/business");
    const logged: unknown[] = [];
    const real = console.error;
    console.error = (m: unknown) => void logged.push(m);
    expect(await cleanUpStep(businessDb(env.DB, B), broken, t.h.deps.clock)).toBe(false);
    console.error = real;
    expect(String(logged[0])).toMatch(/^Deleting old records stopped: Error/);
    expect([await count("job"), (await t.view()).list.stuck]).toEqual([45, true]);
    const left = [];
    for (let i = 0; i < 6; i++) {
      t.h.deps.clock.advanceMinutes(15);
      await t.h.scheduled(EVERY_15_MINUTES);
      left.push(await count("job"));
    }
    expect(left).toEqual([25, 5, 0, 0, 0, 0]);
    expect(await t.view()).toMatchObject({ list: null, before: [{ jobs: 45, photos: 1, contacts: 1 }] });
    expect(await files()).toEqual([]);
  });

  it("the number of a deleted job is never given out again", async () => {
    const t = await setup();
    const who = await t.person("Nandi Example");
    const stays = await t.job(who, null);
    const last = await t.job(who, "2010-01-01");
    await t.clean();
    expect((await t.job(who, null)).number).toBe(last.number + 1);
    // After the switch it carries on from Bigin's numbers, and there it's the same.
    await sql("INSERT INTO bigin_switch (business_id, highest, switched_at) VALUES (?, 5004, 0)", B);
    const [a, b] = [await t.job(who, null), await t.job(who, "2010-01-01")];
    expect([a.number, b.number]).toEqual([5005, 5006]);
    await t.clean();
    expect((await t.job(who, null)).number).toBe(5007);
    expect(stays.number).toBe(90001);
  });

  it("only the owner sees or approves it", async () => {
    const t = await setup();
    await t.ok("POST", "/users", { name: "Olga Office", email: "olga@example.co.za", role: "office" });
    const olga = await t.h.signIn("olga@example.co.za");
    for (const [method, path] of [["GET", "/old-records"], ["POST", "/old-records/approve"], ["GET", "/contacts/x/everything"], ["DELETE", "/contacts/x/everything"]] as const) expect((await t.call(method, path, undefined, olga)).status).toBe(403);
  });
});

/** Records that came from Bigin, with their files, as the copy and the backup leave them. */
async function fromBigin(t: Awaited<ReturnType<typeof setup>>) {
  const who = await t.person("Nandi Example");
  await sql("UPDATE contact SET updated_at = ? WHERE id = ?", DAY("2026-10-01"), who); // when it was copied
  await sql("DELETE FROM contact_event WHERE contact_id = ?", who);
  await sql("INSERT INTO contact_bigin (contact_id, business_id, module, bigin_id, hash, copied_at) VALUES (?, ?, 'Contacts', 'c1', '', 0)", who, B);
  await env.DB.batch([
    env.DB.prepare("INSERT INTO app_user (id, business_id, name, email, role, is_owner, active, is_system, created_at) VALUES ('copy', ?, 'Bigin copy', 'copy@x.invalid', 'office', 0, 0, 1, 0)").bind(B),
    ...([["old", 501, "2019-05-01"], ["new", 502, "2026-05-01"]] as const).flatMap(([id, number, day]) => [
      env.DB.prepare("INSERT INTO job (id, business_id, number, status, customer_id, payer_id, service_line, service_suburb, warranty, appliance_type, reported_fault, created_at, created_by) VALUES (?, ?, ?, 'Closed', ?, ?, '', '', 0, 'Oven', 'Cold', ?, 'copy')").bind(id, B, number, who, who, DAY("2019-04-01")),
      env.DB.prepare("INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, hash, copied_at) VALUES (?, ?, ?, 'Closed Won', '', 0)").bind(id, B, `j-${id}`),
      env.DB.prepare("INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, created_at, created_by) VALUES (?, ?, ?, 'copy', ?, '', 0, 'Done', 0, 'copy')").bind(`v-${id}`, B, id, day),
      env.DB.prepare("INSERT INTO visit_bigin (visit_id, business_id, bigin_id, hash, copied_at) VALUES (?, ?, ?, '', 0)").bind(`v-${id}`, B, `v-${id}`),
    ]),
    env.DB.prepare("INSERT INTO bigin_note (business_id, trial, module, bigin_id, reason, name, detail) VALUES (?1, 0, 'Pipelines', 'j-old', 'unknown_partner', 'Nandi Example', ''), (?1, 0, 'Contacts', 'c1', 'check_number', 'Nandi Example', '')").bind(B),
  ]);
  const file = async (id: string, on: string, type: string, state = "saved") => {
    await sql("INSERT INTO bigin_file (business_id, bigin_id, module, record_id, belongs_to, name, size_bytes, made_at, state, content_type) VALUES (?, ?, 'Events', ?, ?, ?, 4, 0, ?, ?)", B, id, on, on, `${id}.name`, state, type);
    await env.PHOTOS.put(`bigin/${B}/files/${id}`, "data");
  };
  await file("photo-old", "v-old", "image/jpeg");
  await file("heic-old", "j-old", "image/heic");
  await file("pdf-old", "j-old", "application/pdf");
  await file("bad-old", "j-old", "image/jpeg", "failed");
  await file("photo-new", "v-new", "image/jpeg");
  await file("pdf-new", "j-new", "application/pdf");
  await file("on-contact", "c1", "image/png");
  await file("on-task", "t1", "image/png");
  for (const id of ["old", "new"])
    await sql("INSERT INTO photo (id, business_id, job_id, visit_id, kind_at, r2_key, content_type, size_bytes, added_by, added_at) VALUES (?, ?, ?, ?, 0, ?, 'image/jpeg', 4, 'copy', 0)", `bigin-photo-${id}`, B, id, `v-${id}`, `bigin/${B}/files/photo-${id}`);
  await sql("INSERT INTO bigin_backup (business_id, step, finished_at) VALUES (?, 'List', ?)", B, DAY("2026-11-01"));
  await sql("INSERT INTO bigin_backup_list (business_id, name, saved, size_bytes, saved_at) VALUES (?, 'Contacts.zip', 1, 4, 0)", B);
  await env.PHOTOS.put(`bigin/${B}/lists/Contacts.zip`, "data");
  const switched = (at: string) => sql("INSERT INTO bigin_switch (business_id, highest, switched_at) VALUES (?, 502, ?)", B, DAY(at));
  const stored = async () => (await files(`bigin/${B}/`)).map((k) => k.slice(`bigin/${B}/`.length));
  return { who, switched, stored };
}

describe("what came from Bigin", () => {
  it("stays until two days after the switch, and while its files are still coming", async () => {
    const t = await setup();
    const { switched } = await fromBigin(t);
    const own = await t.job(await t.person("Own Example"), "2010-01-01");
    expect(await t.make()).toMatchObject({ waitsFor: "before_switch", list: { jobs: 1, photoJobs: 0, contacts: 1, backup: false } });
    expect((await t.list("job"))[0].id).toBe(own.id);
    // Approved before the switch, and still not done when it is made.
    await t.approve();
    await switched("2026-11-01");
    await t.finish();
    expect(await count("job WHERE id = 'old'")).toBe(1);
    expect(await t.view()).toMatchObject({ waitsFor: "switch_is_new" });
    expect((await t.call("POST", "/old-records/list")).body).toEqual({ error: "switch_is_new" });
    t.h.deps.clock.advanceMinutes(2 * 24 * 60);
    await sql("UPDATE bigin_backup SET finished_at = NULL, step = 'Files'");
    expect(await t.make()).toMatchObject({ waitsFor: "backup_running", list: { jobs: 0, total: 0 } });
    await sql("UPDATE bigin_backup SET finished_at = 1");
    expect(await t.make()).toMatchObject({ waitsFor: null, list: { jobs: 1, backup: true } });
  });

  it("counts from the last day on which something is known to have happened, and takes the photo out of the backup too", async () => {
    const t = await setup();
    const { switched, stored } = await fromBigin(t);
    await switched("2026-10-01");
    await t.make();
    expect(await t.list("job")).toMatchObject([{ job: "AR501", day: "2019-05-01", about: true, photos: 1 }]);
    await t.approve();
    await t.finish();
    expect(await stored()).toEqual(["files/on-contact", "files/on-task", "files/pdf-new", "files/photo-new", "lists/Contacts.zip"]);
    expect(await count("bigin_note WHERE module = 'Pipelines'")).toBe(0);
    // What stays of a file is its id, so that it is never copied or hung on a job again.
    const { results } = await env.DB.prepare("SELECT bigin_id, name FROM bigin_file WHERE state = 'deleted' ORDER BY bigin_id").all();
    expect(results).toEqual(["bad-old", "heic-old", "pdf-old", "photo-old"].map((bigin_id) => ({ bigin_id, name: "" })));
    expect(await env.DB.prepare("SELECT files, saved, failed, photos FROM bigin_backup").first()).toEqual({ files: 4, saved: 4, failed: 0, photos: 1 });
    await nothingBroken();
  });

  it("its photos go after two years, and its other files with the job", async () => {
    const t = await setup({ years: { ...YEARS, jobs: 10 } });
    const { switched, stored } = await fromBigin(t);
    await switched("2026-10-01");
    expect(await t.make()).toMatchObject({ list: { total: 1, photoJobs: 1, photos: 1 } });
    await t.approve();
    await t.finish();
    expect((await stored()).filter((k) => k.endsWith("old"))).toEqual(["files/pdf-old"]);
    // A second list finds nothing more to do.
    expect((await t.make()).list.total).toBe(0);
  });

  it("the contact goes with its last job, and the full backup when it is old enough itself", async () => {
    const t = await setup();
    const { who, switched, stored } = await fromBigin(t);
    await switched("2026-10-01");
    await sql("UPDATE visit SET date = '2019-05-02' WHERE id = 'v-new'");
    await sql("UPDATE bigin_backup SET finished_at = ?", DAY("2025-11-01"));
    await sql("INSERT INTO bigin_seen (business_id, module, key, bigin_id, name) VALUES (?, 'Contacts', 'phone:1', 'c9', 'Somebody Left')", B);
    expect(await t.make()).toMatchObject({ list: { jobs: 2, contacts: 1, backup: true } });
    await t.approve();
    await t.finish();
    expect(await stored()).toEqual([]);
    expect([await count(`contact WHERE id = '${who}'`), await count("bigin_note"), await count("bigin_seen"), await count("bigin_backup_list"), await count("bigin_file WHERE state != 'deleted'")]).toEqual([0, 0, 0, 0, 0]);
    expect((await t.view()).before).toMatchObject([{ jobs: 2, contacts: 1, backup: true }]);
    expect((await t.make()).list.total).toBe(0);
  });

  it("a deleted file doesn't come back when the files are counted and copied again", async () => {
    const t = await setup({ features: { biginBackup: true, biginCopy: true } });
    const { switched, stored } = await fromBigin(t);
    await switched("2026-10-01");
    await t.clean();
    const { archive } = t.h.deps;
    const fresh = archive.add("Pipelines", "j-new", "fresh.jpg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).keys()]));
    const again = archive.add("Pipelines", "j-old", "again.jpg", Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...Array(40).keys()]));
    await sql("INSERT INTO bigin_file (business_id, bigin_id, module, record_id, belongs_to, name, size_bytes, made_at, state) VALUES (?, ?, 'Pipelines', 'j-old', 'j-old', '', 0, 0, 'deleted')", B, again);
    await t.ok("POST", "/bigin-backup/count");
    for (let i = 0; i < 60 && ["counting", "saving"].includes((await t.ok("POST", "/bigin-backup/step")).state); i++);
    await t.ok("POST", "/bigin-backup/start");
    for (let i = 0; i < 60 && (await t.ok("POST", "/bigin-backup/step")).state === "saving"; i++);
    expect(await t.ok("GET", "/bigin-backup")).toMatchObject({ state: "done", files: { waiting: 0, failed: 0 } });
    const now = await stored();
    expect(now).toContain(`files/${fresh}`);
    expect(now).not.toContain(`files/${again}`);
    expect(await count(`bigin_file WHERE bigin_id = '${again}' AND state = 'deleted' AND name = ''`)).toBe(1);
    expect(new TextDecoder().decode(await (await env.PHOTOS.get(`bigin/${B}/lists/Files.csv`))!.arrayBuffer())).not.toContain(again);
  });
});

describe("one person who asks", () => {
  it("everything about them comes in one answer, without the names of others on the job", async () => {
    const t = await setup();
    const [nandi, landlord] = [await t.person("Nandi Example"), await t.person("Lara Landlord")];
    const own = await t.job(nandi, "2025-01-01");
    const shared = await t.job(nandi, null, landlord);
    await t.job(landlord, null);
    const all = await t.ok("GET", `/contacts/${nandi}/everything`);
    expect(all).toMatchObject({ person: { name: "Nandi Example", addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] }, inBackup: false });
    expect(all.jobs.map((j: any) => [j.id, j.isAtAddress, j.pays])).toEqual([[own.id, true, true], [shared.id, true, false]]);
    expect(all.jobs[0]).toMatchObject({ serialNumber: "0000604", problem: "Cold", visits: [{ done: true, result: "Finished", report: "New element" }], parts: [{ what: "Element", quantity: 1 }], books: [{ kind: "Invoice", number: `INV-${own.number}` }], photos: [{ id: own.photo, kind: "plate", type: "image/jpeg" }], files: [] });
    expect(all.messages.map((m: any) => m.number)).toEqual([own.number, shared.number]);
    expect(JSON.stringify(all)).not.toContain("Lara");
    const company = (await t.ok("POST", "/contacts", { kind: "organisation", name: "Milkwood Rentals" })).contact.id;
    expect((await t.call("GET", `/contacts/${company}/everything`)).status).toBe(404);
    expect((await t.call("DELETE", `/contacts/${company}/everything`, { jobs: 0 })).body).toEqual({ error: "only_a_person" });
  });

  it("is deleted with all of their jobs, and with their name in the history of others", async () => {
    const t = await setup();
    const [nandi, sipho] = [await t.person("Nandi Example"), await t.person("Sipho Sample")];
    const own = await t.job(nandi, "2026-10-30");
    const open = await t.job(nandi, null);
    const remove = (jobs: number) => t.call("DELETE", `/contacts/${nandi}/everything`, { jobs });
    expect((await remove(2)).body).toEqual({ error: "open_jobs" });
    await t.ok("PATCH", `/jobs/${open.id}`, { customerId: sipho, payerId: sipho, reportedFault: "Cold, says Nandi Example. Not Nandi Examples" });
    expect(await count(`client_message WHERE contact_id = '${nandi}'`)).toBe(2);
    expect((await remove(2)).body).toEqual({ error: "changed_meanwhile" });
    expect((await remove(1)).body).toEqual({ left: 0, gone: false });
    expect((await remove(0)).body).toEqual({ left: 0, gone: true });
    expect((await remove(0)).status).toBe(404);
    expect((await t.call("GET", `/jobs/${own.id}`)).status).toBe(404);
    expect((await files()).length).toBe(1);
    const history = JSON.stringify(await t.ok("GET", `/jobs/${open.id}/timeline`));
    expect(history).toContain("At the address: […] → Sipho Sample");
    expect((await t.ok("GET", `/jobs/${open.id}`)).reportedFault).toBe("Cold, says […]. Not Nandi Examples");
    for (const table of ["contact", "contact_event", "contact_phone", "client_message", "job_event", "job"]) expect(JSON.stringify((await env.DB.prepare(`SELECT * FROM ${table}`).all()).results)).not.toMatch(/Nandi Example(?!s)/);
    await nothingBroken();
  });

  it("a person from Bigin has to wait for the switch, and their files go too", async () => {
    const t = await setup();
    const { who, switched, stored } = await fromBigin(t);
    expect((await t.call("DELETE", `/contacts/${who}/everything`, { jobs: 2 })).body).toEqual({ error: "before_switch" });
    expect((await t.ok("GET", `/contacts/${who}/everything`)).jobs.map((j: any) => j.files.map((f: any) => f.id).sort())).toEqual([["heic-old", "pdf-old"], ["pdf-new"]]);
    await switched("2026-10-01");
    for (const jobs of [2, 0]) await t.ok("DELETE", `/contacts/${who}/everything`, { jobs });
    expect(await stored()).toEqual(["files/on-task", "lists/Contacts.zip"]);
  });
});
