import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { EVERY_15_MINUTES, NIGHTLY } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

/** Copying contacts and companies from a made-up Bigin (#38, ADR 0015). Jobs and visits are in bigin-jobs.test.ts. */

async function setup() {
  const h = harness({ biginCopy: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const act = async (action: string) => (await call("POST", `/bigin-copy/${action}`)).body;
  const { bigin, clock } = h.deps;
  const person = (Last_Name: string, fields: object = {}) => bigin.add("Contacts", { First_Name: "Made-up", Last_Name, ...fields });
  const company = (Account_Name: string, fields: object = {}) => bigin.add("Accounts", { Account_Name, ...fields });
  /** The screen asks for one page after the other until there is nothing left to do. */
  const finish = async () => {
    for (let i = 0; i < 50; i++) {
      const view = await act("step");
      if (!view.running) return view;
    }
    throw new Error("The copy never finished");
  };
  const check = async () => (await act("check"), finish());
  const copyAll = async () => (await check(), await act("start"), finish());
  const quarter = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      clock.advanceMinutes(15);
      await h.scheduled(EVERY_15_MINUTES);
    }
  };
  const find = async (q: string) => (await call("GET", `/contacts?q=${encodeURIComponent(q)}`)).body as any[];
  const open = async (q: string) => (await call("GET", `/contacts/${(await find(q))[0].id}`)).body;
  const add = async (body: object) => (await call("POST", "/contacts", { kind: "person", ...body })).body.contact;
  /** The pages of records that were asked for. */
  const asked = () => h.deps.calls.crm.flatMap((c) => ("module" in c ? [c] : []));
  return { h, asked, call, act, bigin, clock, person, company, finish, check, copyAll, quarter, find, open, add };
}

/** Everything about contacts, to show that nothing changed. */
async function contacts() {
  const tables = ["contact", "contact_phone", "contact_address", "contact_company", "contact_bigin"];
  return Promise.all(tables.map(async (t) => (await env.DB.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()).results));
}
const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

describe("a check", () => {
  it("adds and changes nothing, and says what a copy would do", async () => {
    const t = await setup();
    await t.add({ name: "Nandi Here", phones: ["082 555 0101"], email: "nandi@home.example" });
    await t.add({ name: "Peter One", phones: ["083 555 0122"] });
    await t.add({ name: "Peter Two", phones: ["021 555 0122"], email: "peter@home.example" });
    const before = await contacts();

    t.company("Milkwood Rentals", { Phone: "021 555 0999" });
    t.person("Nandi", { Mobile: "0825550101" }); // the same number as Nandi Here
    t.person("Peter", { Mobile: "083 555 0122", Email: "Peter@home.example" }); // could be either Peter
    t.person("Aisha", { Mobile: "084 555 0133" });
    t.person("Aisha again", { Mobile: "+27 84 555 0133" });
    t.person("Johan", { Mobile: "072 555 014" });
    t.bigin.pageSize = 2;
    const view = await t.check();

    expect(await contacts()).toEqual(before);
    expect(view).toMatchObject({
      connected: true, on: false, copied: { companies: 0, people: 0 }, running: null,
      last: { check: true, companies: 1, people: 5, added: 4, linked: 1, changed: 0, same: 0, skipped: 1, lastError: null },
      report: {
        check: true,
        twoMatches: { total: 1, rows: [{ name: "Made-up Peter", company: false, detail: "Peter One, Peter Two" }] },
        matches: { total: 1, rows: [{ name: "Made-up Nandi", company: false, detail: "Nandi Here" }] },
        numbers: { total: 1, rows: [{ name: "Made-up Johan", company: false, detail: "072 555 014" }] },
        noName: { total: 0, rows: [] },
        shared: { total: 1, rows: [{ value: "+27845550133", more: 0 }] },
      },
    });
    expect(view.report.shared.rows[0].people.map((p: any) => p.name).sort()).toEqual(["Made-up Aisha", "Made-up Aisha again"]);
    // Of what it read, only the shared number is still there.
    expect(await count("bigin_seen")).toBe(2);
  });

  it("has to come before the copy, and again after the copy was stopped", async () => {
    const t = await setup();
    t.person("Nandi");
    const start = () => t.call("POST", "/bigin-copy/start");
    expect((await start()).body).toEqual({ error: "check_first" });
    await t.act("check");
    expect((await start()).body).toEqual({ error: "still_running" });
    await t.finish();
    expect((await start()).body).toMatchObject({ on: true, running: { check: false, everything: true } });
    expect((await t.call("POST", "/bigin-copy/check")).body).toEqual({ error: "copy_is_on" });
    await t.act("stop");
    expect((await start()).body).toEqual({ error: "check_first" });
  });

  it("goes on by itself on the schedule, but starts no copy", async () => {
    const t = await setup();
    for (let i = 0; i < 5; i++) t.person(`P${i}`);
    t.bigin.pageSize = 2;
    await t.act("check");
    await t.quarter(3);
    expect((await t.call("GET", "/bigin-copy")).body).toMatchObject({ on: false, running: null, last: { check: true, people: 5 } });
    t.h.deps.calls.crm.length = 0;
    await t.quarter(2);
    expect(t.h.deps.calls.crm).toEqual([]);
    expect(await count("contact")).toBe(0);
  });

  it("is forgotten after a week when nobody acts on it, because it holds names and numbers", async () => {
    const t = await setup();
    t.person("Aisha", { Mobile: "084 555 0133" });
    t.person("Aisha again", { Mobile: "084 555 0133 x" });
    t.person("Aisha once more", { Mobile: "084 555 0133" });
    await t.check();
    t.clock.advanceDays(6);
    await t.h.scheduled(NIGHTLY);
    expect([await count("bigin_seen"), await count("bigin_note")]).toEqual([2, 1]);
    t.clock.advanceDays(2);
    await t.h.scheduled(NIGHTLY);
    expect([await count("bigin_seen"), await count("bigin_note"), await count("bigin_run")]).toEqual([0, 0, 0]);
  });
});

describe("the copy", () => {
  it("brings companies and people with all their details, and shows a company's people under it", async () => {
    const t = await setup();
    const milkwood = t.company("Milkwood Rentals", { Phone: "021 555 0999", Billing_Street: "2 Lantern Road", Billing_City: "Milkwood" });
    t.person("Peter", { Account_Name: { id: milkwood, name: "Milkwood Rentals" }, Mobile: "083 555 0122", Phone: "021 555 01", Email: "Peter@home.example", Mailing_Street: "14 Kettle Lane, Unit 4", Mailing_City: "Milkwood", Description: "Call first" });
    t.person("Aisha");
    const view = await t.copyAll();
    expect(view).toMatchObject({ on: true, copied: { companies: 1, people: 2 }, last: { check: false, companies: 1, people: 2, added: 3 } });

    const peter = await t.open("Peter");
    expect(peter).toMatchObject({
      kind: "person", name: "Made-up Peter", phones: ["+27835550122", "021 555 01"], email: "peter@home.example", addresses: [{ line: "14 Kettle Lane, Unit 4", suburb: "Milkwood" }],
      notes: "Call first", company: { name: "Milkwood Rentals" }, fromBigin: true,
    });
    const company = await t.open("Milkwood Rentals");
    expect(company).toMatchObject({ id: peter.company.id, kind: "organisation", phones: ["+27215550999"], fromBigin: true, people: [{ id: peter.id, name: "Made-up Peter" }] });
    expect(await t.open("Aisha")).toMatchObject({ phones: [], addresses: [], company: null });
  });

  it("run twice makes no duplicates and changes nothing", async () => {
    const t = await setup();
    const company = t.company("Milkwood Rentals");
    for (let i = 0; i < 7; i++) t.person(`P${i}`, { Mobile: `082 555 010${i}`, Account_Name: { id: company } });
    t.bigin.pageSize = 3;
    await t.copyAll();
    const before = await contacts();
    expect(before[0]).toHaveLength(8);
    await t.quarter(3);
    expect(await contacts()).toEqual(before);
    t.clock.advanceDays(3);
    await t.act("start"); // reads everything once more
    expect((await t.finish()).last).toMatchObject({ everything: true, people: 7, companies: 1, same: 8, added: 0, changed: 0 });
    expect(await contacts()).toEqual(before);
  });

  it("shows a change made in Bigin within 30 minutes, and asks only for what changed", async () => {
    const t = await setup();
    const [old, next] = [t.company("Old Company"), t.company("New Company")];
    const nandi = t.person("Nandi", { Mobile: "082 555 0101", Mailing_Street: "14 Kettle Lane", Description: "Old note", Account_Name: { id: old } });
    t.person("Peter", { Mobile: "083 555 0122" });
    await t.copyAll();
    const { id } = await t.open("Nandi");

    t.clock.advanceMinutes(60);
    t.bigin.change("Contacts", nandi, { Mobile: "084 555 0133", Mailing_Street: null, Description: null, Account_Name: { id: next } });
    await t.quarter(1);

    const now = (await t.call("GET", `/contacts/${id}`)).body;
    expect(now).toMatchObject({ phones: ["+27845550133"], addresses: [], notes: null, company: { name: "New Company" } });
    expect((await t.open("Old Company")).people).toEqual([]);
    await t.quarter(2);
    const lastAsked = t.asked().filter((c) => c.module === "Contacts").at(-1)!;
    expect(lastAsked.token).toBeNull();
    expect(lastAsked.since).toBeGreaterThan(t.clock.now() - 45 * 60_000);
    expect((await t.call("GET", "/bigin-copy")).body.last).toMatchObject({ everything: false });
  });

  it("links a person whose company comes later", async () => {
    const t = await setup();
    t.person("Peter", { Account_Name: { id: "later", name: "Later" } });
    await t.copyAll();
    expect((await t.open("Peter")).company).toBeNull();
    t.clock.advanceMinutes(30);
    t.bigin.change("Accounts", "later", { id: "later", Account_Name: "Late Company" });
    await t.quarter(1);
    expect((await t.open("Peter")).company).toMatchObject({ name: "Late Company" });
  });

  it("joins a contact that was already here by phone, then email, and leaves two possible matches for a person", async () => {
    const t = await setup();
    const byPhone = await t.add({ name: "By phone", phones: ["082 555 0101"], addresses: [{ line: "Old", suburb: "" }] });
    const byEmail = await t.add({ name: "By email", email: "aisha@home.example" });
    const one = await t.add({ name: "Peter One", phones: ["083 555 0122"] });
    await t.add({ name: "Peter Two", phones: ["083 555 0122"] });
    const firm = await t.add({ kind: "organisation", name: "A firm", phones: ["084 555 0133"] });
    t.person("Nandi", { Mobile: "082 555 0101" });
    t.person("Aisha", { Email: "AISHA@home.example" });
    t.person("Peter", { Mobile: "083 555 0122" });
    t.person("Same number as a firm", { Mobile: "084 555 0133" });
    const view = await t.copyAll();

    expect(view.last).toMatchObject({ linked: 2, skipped: 1, added: 1 });
    expect((await t.call("GET", `/contacts/${byPhone.id}`)).body).toMatchObject({ name: "Made-up Nandi", fromBigin: true, addresses: [] });
    expect((await t.call("GET", `/contacts/${byEmail.id}`)).body).toMatchObject({ name: "Made-up Aisha", fromBigin: true });
    expect((await t.call("GET", `/contacts/${firm.id}`)).body).toMatchObject({ name: "A firm", fromBigin: false });
    expect((await t.find("083 555 0122")).map((c) => c.name)).toEqual(["Peter One", "Peter Two"]);
    expect(view.report.twoMatches).toMatchObject({ total: 1, rows: [{ name: "Made-up Peter" }] });

    // Once somebody has cleared it up here, reading everything again brings Peter in.
    await t.call("PATCH", `/contacts/${one.id}`, { ...one, phones: ["085 555 0144"] });
    t.clock.advanceMinutes(5);
    await t.act("start");
    expect((await t.finish()).report.twoMatches.total).toBe(0);
    expect((await t.find("083 555 0122")).map((c) => c.name)).toEqual(["Made-up Peter"]);
  });

  it("never joins two Bigin records to each other, but lists that they share a number", async () => {
    const t = await setup();
    await t.add({ name: "Already here", phones: ["082 555 0101"] });
    t.person("One", { Mobile: "082 555 0101" });
    t.person("Two", { Mobile: "082 555 0101" });
    const view = await t.copyAll();
    expect(await count("contact")).toBe(2);
    expect(view.report.shared).toMatchObject({ total: 1, rows: [{ value: "+27825550101" }] });
    expect(view.report.shared.rows[0].people.every((p: any) => p.contactId)).toBe(true);
  });

  it("keeps a number that isn't valid, and a record without a name", async () => {
    const t = await setup();
    t.person("Johan", { Mobile: "072 555 014" });
    t.bigin.add("Contacts", { Last_Name: null, Email: "someone@home.example" });
    const view = await t.copyAll();
    expect((await t.find("072 555 014"))[0]).toMatchObject({ name: "Made-up Johan", phones: ["072 555 014"] });
    expect(view.report).toMatchObject({ numbers: { total: 1 }, noName: { total: 1, rows: [{ name: "someone@home.example" }] } });
  });
});

describe("a copy that stops halfway", () => {
  it("goes on from the same page, and misses and doubles nothing", async () => {
    const t = await setup();
    for (let i = 0; i < 9; i++) t.person(`P${i}`);
    t.bigin.pageSize = 2;
    await t.check();
    await t.act("start");
    await t.act("step"); // companies
    await t.act("step"); // the first people
    t.bigin.failNext(1);
    const failed = await t.act("step");
    expect(failed.running).toMatchObject({ people: 2, lastError: "Bigin: Internal server error (INTERNAL_ERROR)", lastErrorAt: t.clock.now() });
    expect(await count("contact")).toBe(2);
    await t.quarter(2);
    expect(t.asked().filter((c) => c.module === "Contacts").slice(-4).map((c) => c.token)).toEqual(["2", "4", "6", "8"]);
    await t.quarter(1);
    expect((await t.call("GET", "/bigin-copy")).body).toMatchObject({ running: null, last: { people: 9, added: 9, lastError: null } });
    expect(await count("contact")).toBe(9);
  });

  it("starts at the first page again when Bigin's way to the next page has run out", async () => {
    const t = await setup();
    for (let i = 0; i < 5; i++) t.person(`P${i}`);
    t.bigin.pageSize = 2;
    await t.check();
    await t.act("start");
    await t.act("step");
    await t.act("step");
    t.clock.advanceDays(2);
    expect((await t.finish()).last).toMatchObject({ people: 5, same: 2, added: 3 });

    // The same when Bigin refuses it without a date.
    t.bigin.tokenDays = null;
    await t.act("start");
    await t.act("step");
    await t.act("step");
    t.bigin.failNext(1, { retryable: false, message: "Bigin: invalid token (INVALID_DATA)" });
    expect((await t.act("step")).running).toMatchObject({ people: 0, lastError: "Bigin: invalid token (INVALID_DATA)" });
    expect((await t.finish()).last).toMatchObject({ people: 5, same: 5 });
    expect(await count("contact")).toBe(5);
  });

  it("does a page only once when two ask for it at the same time", async () => {
    const t = await setup();
    t.person("Nandi");
    await t.check();
    await t.act("start");
    await env.DB.prepare("UPDATE bigin_run SET busy_until = ?").bind(t.clock.now() + 60_000).run();
    t.h.deps.calls.crm.length = 0;
    await t.act("step");
    expect(t.h.deps.calls.crm).toEqual([]);
    t.clock.advanceMinutes(2); // whoever was at it has died
    expect((await t.finish()).last).toMatchObject({ people: 1, added: 1 });
  });
});

describe("a copied contact", () => {
  it("can't be changed here, but can get a job", async () => {
    const t = await setup();
    t.person("Nandi", { Mobile: "082 555 0101" });
    await t.copyAll();
    const nandi = await t.open("Nandi");
    const res = await t.call("PATCH", `/contacts/${nandi.id}`, { ...nandi, name: "Changed" });
    expect([res.status, res.body]).toEqual([409, { error: "change_in_bigin" }]);
    expect((await t.open("Nandi")).name).toBe("Made-up Nandi");
    const job = await t.call("POST", "/jobs", { customerId: nandi.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, appliance: { type: "Oven" }, reportedFault: "Cold" });
    expect(job.status).toBe(201);
  });
});

describe("who may do it", () => {
  it("is the owner alone", async () => {
    const t = await setup();
    for (const role of ["office", "technician"]) {
      await t.call("POST", "/users", { name: role, email: `${role}@example.co.za`, role });
      const cookie = await t.h.signIn(`${role}@example.co.za`);
      expect((await t.call("GET", "/bigin-copy", undefined, cookie)).status).toBe(403);
      for (const action of ["check", "step", "start", "stop"]) expect((await t.call("POST", `/bigin-copy/${action}`, undefined, cookie)).status).toBe(403);
    }
    expect((await t.h.call("GET", "/api/bigin-copy")).status).toBe(401);
    expect((await t.call("POST", "/bigin-copy/other")).status).toBe(404);
  });

  it("nobody, while Bigin isn't connected", async () => {
    const t = await setup();
    t.h.deps.crm.ready = false;
    expect((await t.call("GET", "/bigin-copy")).body).toMatchObject({ connected: false, on: false, report: null });
    expect((await t.call("POST", "/bigin-copy/check")).body).toEqual({ error: "bigin_not_connected" });
  });
});

it("copies a full page of long records within the database's limits", async () => {
  const t = await setup();
  const company = t.company("Milkwood Rentals");
  for (let i = 0; i < 200; i++) t.person(`P${i}`, { Mobile: `0825550${String(i).padStart(3, "0")}`, Phone: "bad", Email: `p${i}@home.example`, Mailing_Street: "14 Kettle Lane", Description: "x".repeat(8000), Account_Name: { id: company } });
  expect((await t.copyAll()).last).toMatchObject({ people: 200, added: 201 });
  expect((await t.open("Milkwood Rentals")).people).toHaveLength(200);
  expect(await count("contact_phone")).toBe(400);
});
