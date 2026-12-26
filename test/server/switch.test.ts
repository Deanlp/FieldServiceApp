import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { EVERY_15_MINUTES } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

const VISIT = "2026-11-03T09:00:00+02:00";

/** The day of the switch, on a made-up Bigin (#58, ADR 0030): the checks, the switch, the first job after it, and the way back. */
async function setup() {
  const h = harness({ biginCopy: true, biginSwitch: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const get = async (path: string) => (await call("GET", path)).body;
  const { bigin, clock } = h.deps;
  const nandi = bigin.add("Contacts", { Last_Name: "Nandi Example", Mobile: "0825550101", Mailing_Street: "14 Kettle Lane" });
  const sipho = bigin.add("Contacts", { Last_Name: "Sipho Sample", Mobile: "0825550102", Mailing_Street: "2 Lantern Road" });
  const job = (number: number, fields: object = {}) => bigin.add("Pipelines", { Deal_Name: `Job ${number}`, Job_Number: `AR${number}`, Stage: "Doing", Contact_Name: { id: nandi, name: "Nandi Example" }, Type: "Dishwasher", Description: "It leaks", ...fields });
  const ids = {
    nandi, sipho, planned: job(5001), claim: job(5002, { Stage: "SMEG tickets to be submitted", Warranty: true }), closed: job(5003, { Stage: "Closed Won" }), other: job(5004, { Contact_Name: { id: sipho, name: "Sipho Sample" } }),
    visit: "",
  };
  ids.visit = bigin.add("Events", { Event_Title: "Visit", Related_To: { id: ids.planned }, Start_DateTime: VISIT, Owner: { name: "Tumi Example", email: "tumi@example.co.za" } });
  const tech = (await call("POST", "/users", { name: "Tumi", email: "tumi@example.co.za", role: "technician" })).body.id as string;
  const finish = async () => {
    for (let i = 0; i < 80 && (await call("POST", "/bigin-copy/step")).body.running; i++);
  };
  const readAll = async () => (clock.advanceMinutes(1), await call("POST", "/bigin-copy/start"), await finish(), clock.advanceMinutes(1));
  const quarter = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      clock.advanceMinutes(15);
      await h.scheduled(EVERY_15_MINUTES);
    }
  };
  await call("POST", "/bigin-copy/check");
  await finish();
  await readAll();
  const view = () => get("/switch");
  const tickAll = async () => {
    for (const j of (await get("/switch/jobs")).jobs) await call("PUT", `/switch/jobs/${j.id}`, { checked: true });
  };
  const go = (number = "AR5004") => call("POST", "/switch/go", { number });
  const open = (n: number) => get(`/jobs/AR${n}`);
  const newJob = async () =>
    (await call("POST", "/jobs", { customerId: (await open(5001)).customer.id, serviceAddress: { line: "14 Kettle Lane", suburb: "" }, appliance: { type: "Oven" }, reportedFault: "Cold", feeBeforeVisit: false })).body;
  const book = async (n: number, date = "2026-11-05") => (await call("POST", `/jobs/${(await open(n)).id}/visits`, { technicianId: tech, date })).body;
  return { h, owner, call, get, bigin, clock, ids, job, tech, finish, readAll, quarter, view, tickAll, go, open, newJob, book };
}
type T = Awaited<ReturnType<typeof setup>>;
const count = async (sql: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${sql}`).first<{ n: number }>())!.n;
const nothingBroken = async () => expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);

describe("before the switch", () => {
  it("nothing can be switched while one of the checks is red", async () => {
    const t = await setup();
    expect(await t.view()).toMatchObject({ ready: false, checks: { copy: true, leftOut: true, jobs: false, number: true, putBack: true }, jobs: { total: 3, checked: 0 }, number: { highest: 5004, isHere: true, next: 5005, own: 0 }, switched: null });
    expect((await t.go()).body).toEqual({ error: "not_ready" });
    await t.tickAll();
    expect(await t.view()).toMatchObject({ ready: true, jobs: { total: 3, checked: 3 } });

    // The copy is off, too old, or has never read everything.
    await t.call("POST", "/bigin-copy/stop");
    expect(await t.view()).toMatchObject({ ready: false, checks: { copy: false } });
    await t.call("POST", "/bigin-copy/check");
    await t.finish();
    await t.readAll();
    expect((await t.view()).ready).toBe(true);
    t.clock.advanceMinutes(70);
    expect((await t.view()).checks.copy).toBe(false);
    await t.quarter(2);
    expect((await t.view()).checks.copy).toBe(true);
    for (let i = 0; i < 8; i++) await t.quarter(12);
    expect(await t.view()).toMatchObject({ checks: { copy: false } }); // it copies, but read everything more than a day ago
    expect((await t.go()).body).toEqual({ error: "not_ready" });
    expect(await count("job_bigin WHERE here_at IS NOT NULL")).toBe(0);
  });

  it("a record that is left out has to be put right, or left behind on purpose", async () => {
    const t = await setup();
    await t.tickAll();
    t.clock.advanceMinutes(20);
    const wrong = t.bigin.add("Pipelines", { Deal_Name: "No number", Stage: "Doing", Contact_Name: { id: t.ids.nandi, name: "Nandi Example" } });
    await t.readAll();
    let view = await t.view();
    expect(view).toMatchObject({ ready: false, checks: { leftOut: false }, leftOut: { rows: [{ reason: "no_job_number", n: 1 }], accepted: false } });
    expect((await t.call("POST", "/switch/leave-out", { words: "" })).body).toEqual({ error: "changed_meanwhile" });
    view = (await t.call("POST", "/switch/leave-out", { words: view.leftOut.words })).body;
    expect(view).toMatchObject({ ready: true, leftOut: { accepted: true } });
    // One more, and the yes no longer covers it.
    t.job(5004, { Deal_Name: "Same number" });
    await t.readAll();
    expect((await t.view()).checks.leftOut).toBe(false);
    t.bigin.change("Pipelines", wrong, { Job_Number: "AR5010" });
    await t.readAll();
    expect(await t.view()).toMatchObject({ leftOut: { rows: [{ reason: "number_twice", n: 1 }] }, number: { highest: 5010 } });
  });

  it("the highest number counts a job that was left out, and follows a number that is put right", async () => {
    const t = await setup();
    const high = t.job(50060, { Contact_Name: null });
    await t.readAll();
    expect((await t.view()).number).toMatchObject({ highest: 50060, isHere: false, next: 50061 });
    t.bigin.change("Pipelines", high, { Job_Number: "AR5006" });
    await t.readAll();
    expect((await t.view()).number).toMatchObject({ highest: 5006, next: 5007 });
  });

  it("the office goes through the open jobs, and a tick goes when something changes in Bigin", async () => {
    const t = await setup();
    await t.call("POST", "/users", { name: "Olga Office", email: "olga@example.co.za", role: "office" });
    const olga = await t.h.signIn("olga@example.co.za");
    const { jobs } = (await t.call("GET", "/switch/jobs", undefined, olga)).body;
    expect(jobs.map((j: any) => [j.number, j.status, j.atAddress, j.billing, j.visit, j.technician, j.stage])).toEqual([
      [5001, "In progress", "Nandi Example", null, "2026-11-03", "Tumi", "Doing"], [5002, "To submit to SMEG", "Nandi Example", null, null, null, "SMEG tickets to be submitted"], [5004, "To book", "Sipho Sample", null, null, null, "Doing"],
    ]);
    for (const j of jobs) await t.call("PUT", `/switch/jobs/${j.id}`, { checked: true }, olga);
    expect((await t.call("PUT", `/switch/jobs/${jobs[1].id}`, { checked: false }, olga)).body).toEqual({ total: 3, checked: 2 });
    expect((await t.call("POST", "/switch/go", { number: "AR5004" }, olga)).status).toBe(403);
    const ticked = async () => (await t.get("/switch/jobs")).jobs.map((j: any) => [j.number, j.checked, j.by]);
    expect(await ticked()).toEqual([[5002, false, null], [5001, true, "Olga Office"], [5004, true, "Olga Office"]]);
    // Its visit moves, and the address of the other one changes.
    t.clock.advanceMinutes(20);
    t.bigin.change("Events", t.ids.visit, { Start_DateTime: "2026-11-04T09:00:00+02:00" });
    await t.quarter(2);
    expect(await ticked()).toEqual([[5001, false, "Olga Office"], [5002, false, null], [5004, true, "Olga Office"]]);
    t.clock.advanceMinutes(20);
    t.bigin.change("Contacts", t.ids.sipho, { Mailing_Street: "3 Lantern Road" });
    await t.quarter(2);
    expect((await ticked())[2]).toEqual([5004, false, "Olga Office"]);
  });
});

describe("the switch", () => {
  const switched = async () => {
    const t = await setup();
    await t.tickAll();
    const own = await t.newJob(); // made here before the switch
    await t.tickAll();
    expect((await t.go()).status).toBe(200);
    return { ...t, own };
  };

  it("asks for the number, and for a Bigin in which nothing changed since", async () => {
    const t = await setup();
    await t.tickAll();
    expect((await t.go("AR5005")).body).toEqual({ error: "other_number" });
    expect((await t.go("")).body).toEqual({ error: "other_number" });
    t.bigin.change("Contacts", t.ids.nandi, { Mobile: "0825550199" });
    expect((await t.go()).body).toEqual({ error: "changed_in_bigin" });
    await t.quarter(2);
    await t.tickAll();
    t.bigin.failNext();
    expect((await t.go()).body).toEqual({ error: "bigin_unreachable" });
    expect(await count("job_bigin WHERE here_at IS NOT NULL")).toBe(0);
    expect((await t.go(" ar 5004 ")).body).toMatchObject({ switched: { by: "Owner" }, number: { next: 5005 } });
    expect((await t.go()).body).toEqual({ error: "already_switched" });
  });

  it("lets everything be changed here, and nothing is copied any more", async () => {
    const t = await switched();
    const job = await t.open(5001);
    expect(job.fromBigin).toBe(false);
    expect((await t.call("PATCH", `/jobs/${job.id}`, { reportedFault: "It leaks a lot" })).status).toBe(200);
    const contact = await t.get(`/contacts/${job.customer.id}`);
    expect((await t.call("PATCH", `/contacts/${job.customer.id}`, { ...contact, name: "Nandi Renamed" })).status).toBe(200);
    // Somebody still works in Bigin.
    t.bigin.change("Pipelines", t.ids.planned, { Description: "Changed in Bigin", Stage: "Closed Won" });
    t.bigin.change("Contacts", t.ids.nandi, { Last_Name: "Changed in Bigin" });
    const asked = t.h.deps.calls.crm.length;
    await t.quarter(4);
    for (const action of ["check", "start"]) expect((await t.call("POST", `/bigin-copy/${action}`)).body).toEqual({ error: "already_switched" });
    expect(await t.get("/bigin-copy")).toMatchObject({ switched: true, on: false, running: null });
    expect(t.h.deps.calls.crm.length).toBe(asked);
    expect(await t.open(5001)).toMatchObject({ reportedFault: "It leaks a lot", status: "In progress", customer: { name: "Nandi Renamed" } });
    // What waits for the claim only needs closing.
    expect((await t.call("POST", `/jobs/${(await t.open(5002)).id}/step`, { step: "claimed" })).body.status).toBe("Closed");
    expect((await t.get(`/jobs/${job.id}/timeline`)).map((e: any) => e.note)).toContain("Switched from Bigin. Worked on here from now on");
  });

  it("carries the job numbers on, with no gap and no clash", async () => {
    const t = await switched();
    expect(t.own.number).toBe(90001);
    const made = [];
    for (let i = 0; i < 3; i++) made.push((await t.newJob()).number);
    expect(made).toEqual([5005, 5006, 5007]);
  });
});

describe("going back", () => {
  /** A day in the app: one job is worked on, one contact changes, and a new job comes in. */
  const aDay = async (t: T) => {
    await t.tickAll();
    await t.go();
    t.clock.advanceMinutes(60);
    await t.call("PATCH", `/jobs/${(await t.open(5001)).id}`, { reportedFault: "It leaks a lot" });
    await t.book(5004);
    const sipho = (await t.open(5004)).customer.id;
    await t.call("PATCH", `/contacts/${sipho}`, { ...(await t.get(`/contacts/${sipho}`)), name: "Sipho Renamed" });
    const fresh = [await t.newJob(), await t.newJob()];
    expect(fresh.map((j) => j.number)).toEqual([5005, 5006]);
    t.clock.advanceMinutes(60);
    return fresh;
  };

  it("follows Bigin again, and lists what was done here", async () => {
    const t = await setup();
    const [first, second] = await aDay(t);
    const back = (await t.call("POST", "/switch/back")).body;
    expect(back).toMatchObject({ switched: null, ready: false, checks: { putBack: false, copy: false }, jobs: { checked: 0 } });
    expect(back.putBack).toEqual({
      jobs: [
        { id: expect.any(String), number: 5001, name: "Nandi Example", isNew: false }, { id: expect.any(String), number: 5004, name: "Sipho Renamed", isNew: false },
        { id: first.id, number: 90001, name: "Nandi Example", isNew: true }, { id: second.id, number: 90002, name: "Nandi Example", isNew: true },
      ],
      contacts: [{ id: expect.any(String), name: "Sipho Renamed" }],
    });
    expect((await t.get(`/jobs/${first.id}/timeline`)).at(-1).note).toBe("Back to Bigin. This job was AR5005 until now");
    // Bigin gives the same numbers out, and what nobody touched here follows it.
    t.job(5005, { Contact_Name: { id: t.ids.nandi, name: "Nandi Example" }, Description: "From Bigin" });
    t.bigin.change("Pipelines", t.ids.claim, { Stage: "Closed Won" });
    await t.finish();
    await t.quarter(3);
    expect(await t.open(5005)).toMatchObject({ reportedFault: "From Bigin", fromBigin: true });
    expect(await t.open(5002)).toMatchObject({ status: "Closed", fromBigin: true });
    // What was changed here stays until somebody typed it over.
    expect(await t.open(5001)).toMatchObject({ reportedFault: "It leaks a lot", fromBigin: false });
    await nothingBroken();
  });

  it("each one follows Bigin again once it is typed over, and then the switch can be made again", async () => {
    const t = await setup();
    const fresh = await aDay(t);
    await t.call("POST", "/switch/back");
    await t.finish();
    const { putBack } = await t.view();
    t.bigin.change("Pipelines", t.ids.planned, { Description: "It leaks a lot, typed over" });
    t.job(5005);
    t.job(5006);
    t.bigin.change("Contacts", t.ids.sipho, { Last_Name: "Sipho Typed Over" });
    // Nothing is typed over for this one: the visit that was booked here goes, because Bigin has none.
    for (const j of putBack.jobs) expect((await t.call("POST", "/switch/in-bigin", { job: j.id })).status).toBe(200);
    for (const p of putBack.contacts) await t.call("POST", "/switch/in-bigin", { contact: p.id });
    expect((await t.call("POST", "/switch/in-bigin", { job: putBack.jobs[0].id })).status).toBe(404);
    expect(await t.view()).toMatchObject({ checks: { putBack: true, copy: false }, putBack: { jobs: [], contacts: [] } });
    await t.readAll();
    expect(await t.open(5001)).toMatchObject({ reportedFault: "It leaks a lot, typed over", fromBigin: true });
    expect(await t.open(5004)).toMatchObject({ status: "To book", fromBigin: true, customer: { name: "Sipho Typed Over" } });
    expect(await t.get(`/jobs/${(await t.open(5004)).id}/visits`)).toEqual([]);
    expect((await t.get(`/jobs/${fresh[0].id}`)).status).toBe("Closed");
    await nothingBroken();

    await t.tickAll();
    expect((await t.go("AR5006")).body).toMatchObject({ switched: { by: "Owner" } });
    expect((await t.newJob()).number).toBe(5007);
  });

  it("leaves the app the same as before when nothing was done in between", async () => {
    const t = await setup();
    await t.tickAll();
    const tables = ["job", "visit", "contact", "contact_bigin", "job_bigin", "visit_bigin"];
    const all = () => Promise.all(tables.map(async (n) => (await env.DB.prepare(`SELECT * FROM ${n}`).all()).results));
    const before = await all();
    await t.go();
    expect(await all()).not.toEqual(before);
    await t.call("POST", "/switch/back");
    expect(await all()).toEqual(before);
    await t.finish();
    expect(await all()).toEqual(before);
  });

  it("is possible for two days", async () => {
    const t = await setup();
    expect((await t.call("POST", "/switch/back")).body).toEqual({ error: "not_switched" });
    await t.tickAll();
    await t.go();
    t.clock.advanceMinutes(48 * 60 + 1);
    expect((await t.call("POST", "/switch/back")).body).toEqual({ error: "too_late" });
    expect((await t.view()).switched).not.toBeNull();
  });
});
