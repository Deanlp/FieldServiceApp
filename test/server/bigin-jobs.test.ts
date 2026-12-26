import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { BiginModule } from "../../src/domain/bigin-record";
import { EVERY_15_MINUTES, runScheduled } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

/** Copying jobs and visits from a made-up Bigin (#39, ADR 0016). */

const TODAY = "2026-11-02";
const TOMORROW = "2026-11-03T09:00:00+02:00";

async function setup() {
  const h = harness({ biginCopy: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const get = async (path: string, cookie = owner) => (await call("GET", path, undefined, cookie)).body;
  const act = async (action: string) => (await call("POST", `/bigin-copy/${action}`)).body;
  const { bigin, clock } = h.deps;
  const nandi = bigin.add("Contacts", { First_Name: "Nandi", Last_Name: "Example", Mobile: "082 555 0101", Mailing_Street: "14 Kettle Lane", Mailing_City: "Milkwood" });
  let number = 5000;
  const job = (fields: object = {}) => bigin.add("Pipelines", { Deal_Name: "Made-up job", Job_Number: `AR${++number}`, Stage: "Ready for scheduling", Contact_Name: { id: nandi, name: "Nandi Example" }, Type: "Dishwasher", Description: "It leaks", ...fields });
  const visit = (jobId: string | null, fields: object = {}) =>
    bigin.add("Events", { Event_Title: "Made-up visit", Related_To: jobId && { id: jobId }, Start_DateTime: TOMORROW, Owner: { name: "Tumi Example", email: "tumi@example.co.za" }, ...fields });
  const finish = async () => {
    for (let i = 0; i < 80; i++) {
      const view = await act("step");
      if (!view.running) return view;
    }
    throw new Error("The copy never finished");
  };
  const check = async () => (await act("check"), finish());
  const copyAll = async () => (await check(), await act("start"), finish());
  const again = async () => (clock.advanceMinutes(5), await act("start"), finish());
  const quarter = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      clock.advanceMinutes(15);
      await h.scheduled(EVERY_15_MINUTES);
    }
  };
  /** Somebody changes a record in Bigin a while later, and the schedule brings it in. */
  const change = async (module: BiginModule, id: string, fields: object) => {
    clock.advanceMinutes(30);
    bigin.change(module, id, { ...fields });
    await quarter(3);
  };
  const tech = async (name = "Tumi", email = "tumi@example.co.za") => {
    const { id } = (await call("POST", "/users", { name, email, role: "technician" })).body;
    return { id, cookie: await h.signIn(email) };
  };
  const open = (n: number) => get(`/jobs/AR${n}`);
  const visits = async (n: number) => get(`/jobs/${(await open(n)).id}/visits`);
  return { h, call, get, act, bigin, clock, nandi, job, visit, finish, check, copyAll, again, quarter, change, tech, open, visits };
}

/** Everything about jobs, to show that nothing changed. */
async function work() {
  const tables = ["job", "job_event", "job_bigin", "visit", "visit_bigin", "contact", "contact_address"];
  return Promise.all(tables.map(async (t) => (await env.DB.prepare(`SELECT * FROM ${t} ORDER BY rowid`).all()).results));
}

/** What the parts of job 5001 are, and where they stand. */
const partsOf = async (t: Awaited<ReturnType<typeof setup>>) =>
  (await t.get(`/jobs/${(await t.open(5001)).id}/parts`)).map((p: any) => [p.description, p.status]);

describe("a stage in Bigin", () => {
  it.each([
    ["Today", "To book", null, null],
    ["Appointment Booked", "To book", null, null],
    ["Qualification", "To check", null, "Needed"],
    ["Proposal/Price Quote", "Waiting for approval", null, "Quoted"],
    ["Negotiation/Review", "Waiting for approval", null, "Quoted"],
    ["Parts Ordered", "Waiting for parts", null, "Ordered"],
    ["Needs Analysis", "In progress", null, null],
    ["Invoiced", "To check", null, null],
    ["SMEG tickets to be submitted", "To submit to SMEG", null, null],
    ["Closed Won", "Closed", "Repaired", null],
    ["Quote Declined / Expired", "Closed", "Client declined", null],
    ["Closed Lost", "Closed", "Client declined", null],
    ["Closed unable to repair", "Closed", "Can't be repaired", null],
  ])("%s becomes %s", async (Stage, status, closingReason, parts) => {
    const t = await setup();
    t.job({ Stage });
    const view = await t.copyAll();
    expect(view.last).toMatchObject({ jobs: 1, skipped: 0 });
    expect(await t.open(5001)).toMatchObject({ status, closingReason, closedOn: null, labels: Stage === "Needs Analysis" ? ["In the workshop"] : [], fromBigin: true });
    expect(await partsOf(t)).toEqual(parts ? [["Parts from Bigin", parts]] : []);
  });

  it("Doing is In progress while a visit is planned, and To book again when it is done or gone", async () => {
    const t = await setup();
    const job = t.job({ Stage: "Today" });
    const other = t.job({ Stage: "Today" });
    const visit = t.visit(job);
    t.visit(other, { Start_DateTime: "2026-10-01T09:00:00+02:00", Repair_Status: "Did not attend" });
    await t.copyAll();
    expect([(await t.open(5001)).status, (await t.open(5002)).status]).toEqual(["In progress", "To book"]);

    await t.change("Events", visit, { Repair_Status: "Repair Complete" });
    expect((await t.open(5001)).status).toBe("To book");
    const second = t.visit(job);
    await t.quarter(3);
    expect((await t.open(5001)).status).toBe("In progress");
    // The job itself changes, and it stays where it is.
    await t.change("Pipelines", job, { Description: "It still leaks" });
    expect(await t.open(5001)).toMatchObject({ status: "In progress", reportedFault: "It still leaks" });
    t.bigin.remove("Events", second);
    await t.quarter(3);
    expect((await t.open(5001)).status).toBe("To book");
    expect((await t.get(`/jobs/${(await t.open(5001)).id}/timeline`)).map((e: any) => [e.by, e.from, e.to])).toEqual([
      ["Bigin copy", null, "To book"], ["Bigin copy", "To book", "In progress"], ["Bigin copy", "In progress", "To book"], ["Bigin copy", "To book", "In progress"], ["Bigin copy", "In progress", "To book"],
    ]);
  });

  it("that the app doesn't know is reported and never guessed", async () => {
    const t = await setup();
    t.job({ Stage: "On the moon" });
    t.job({ Stage: "On the moon" });
    t.job({ Stage: null });
    const known = t.job();
    const view = await t.copyAll();
    expect(view.copied.jobs).toBe(1);
    expect(view.last).toMatchObject({ jobs: 4, added: 2, skipped: 3 }); // the other one that was added is Nandi
    expect(view.report.unknownStage).toEqual({ total: 3, rows: [{ word: "On the moon", count: 2 }, { word: "No stage", count: 1 }] });
    // A job that is here stays as it was, and is reported too.
    await t.change("Pipelines", known, { Stage: "On the moon", Description: "Changed" });
    expect(await t.open(5004)).toMatchObject({ status: "To book", reportedFault: "It leaks" });
    expect((await t.get("/bigin-copy")).report.unknownStage.rows[0]).toEqual({ word: "On the moon", count: 3 });
    await t.change("Pipelines", known, { Stage: "Invoiced" });
    expect(await t.open(5004)).toMatchObject({ status: "To check", reportedFault: "Changed" });
    expect((await t.get("/bigin-copy")).report.unknownStage.total).toBe(3);
  });
});

describe("a copied job", () => {
  it("has everything that Bigin says about it", async () => {
    const t = await setup();
    t.job({
      Client: "smeg", SMEG_Ticket_Number: "000111", Warranty: true, Type: "Electric Oven / Hob", Make: "smeg", Model: "ov-demo60", Serial_Number: "sn-demo", Description: "It won't heat\nSince Monday",
      ServiceReport: "Element replaced", Created_Time: "2026-10-20T08:00:00+02:00", Stage: "SMEG tickets to be submitted",
    });
    await t.copyAll();
    const [nandi] = await t.get("/contacts?q=Nandi");
    const job = await t.open(5001);
    expect(job).toMatchObject({
      number: 5001, status: "To submit to SMEG", customer: { id: nandi.id }, payer: { id: nandi.id }, partner: { name: "SMEG" }, partnerReference: "000111", warranty: true,
      serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, appliance: { type: "Electric oven / hob", brand: "SMEG", model: "OV-DEMO60", serialNumber: "SN-DEMO" },
      reportedFault: "It won't heat\nSince Monday", feeBeforeVisit: false, createdAt: Date.parse("2026-10-20T06:00:00Z"), fromBigin: true,
      bigin: { stage: "SMEG tickets to be submitted", serviceReport: "Element replaced", note: null },
    });
    expect(await t.get(`/jobs/${job.id}/timeline`)).toEqual([expect.objectContaining({ by: "Bigin copy", from: null, to: "To submit to SMEG", note: "Copied from Bigin" })]);
    expect((await t.get("/jobs?open=true")).jobs).toEqual([expect.objectContaining({ number: 5001, customerName: "Nandi Example" })]);
    expect(await t.get(`/contacts/${nandi.id}/jobs`)).toHaveLength(1);
  });

  it("keeps Bigin's own word in a note when a type or make isn't on the list", async () => {
    const t = await setup();
    t.job({ Type: "Spaceship", Make: "Acme" });
    t.job({ Type: null, Make: null });
    t.job({ Type: "Existing Business", Make: "bosch" });
    await t.copyAll();
    expect(await t.open(5001)).toMatchObject({ appliance: { type: "Other", brand: "Other" }, bigin: { note: "Type in Bigin: Spaceship\nMake in Bigin: Acme" } });
    expect(await t.open(5002)).toMatchObject({ appliance: { type: "Other", brand: null }, bigin: { note: null } });
    expect(await t.open(5003)).toMatchObject({ appliance: { type: "Washing machine", brand: "Bosch" }, bigin: { note: null } });
    // Once the make is on the list, reading everything again uses it.
    await t.call("POST", "/picklists/brand", { value: "Acme" });
    expect((await t.again()).last).toMatchObject({ changed: 1, same: 3 });
    expect(await t.open(5001)).toMatchObject({ appliance: { brand: "Acme" }, bigin: { note: "Type in Bigin: Spaceship" } });
  });

  it("has a partner only when the app knows the name, and lists the others", async () => {
    const t = await setup();
    t.job({ Client: "Word of Mouth" });
    t.job({ Client: "Lantern Homes" });
    t.job({ Client: "Lantern Homes" });
    const before = (await t.get("/settings")).partners.length;
    const view = await t.copyAll();
    expect([(await t.open(5001)).partner, (await t.open(5002)).partner]).toEqual([null, null]);
    expect(view.report.unknownPartner).toEqual({ total: 2, rows: [{ word: "Lantern Homes", count: 2 }] });
    expect((await t.get("/settings")).partners).toHaveLength(before); // none is made up
    await t.call("POST", "/settings/partners", { name: "Lantern Homes", joinsSmegClaim: false });
    expect((await t.again()).report.unknownPartner.total).toBe(0);
    expect((await t.open(5002)).partner).toMatchObject({ name: "Lantern Homes" });
  });

  it("follows a change in Bigin, and gets a day when it closes from now on", async () => {
    const t = await setup();
    const job = t.job({ Stage: "Parts Ordered" });
    await t.copyAll();
    await t.change("Pipelines", job, { Stage: "Closed Won", ServiceReport: "Done", Model: "new" });
    expect(await t.open(5001)).toMatchObject({ status: "Closed", closingReason: "Repaired", closedOn: TODAY, appliance: { model: "NEW" }, bigin: { serviceReport: "Done" } });
    expect(await partsOf(t)).toEqual([]);
    await t.change("Pipelines", job, { Stage: "Needs Analysis" });
    expect(await t.open(5001)).toMatchObject({ status: "In progress", closingReason: null, closedOn: null, labels: ["In the workshop"] });
  });

  it("gets a new address with its contact while it is open, and keeps the old one once it is closed", async () => {
    const t = await setup();
    t.job();
    t.job({ Stage: "Closed Won" });
    await t.copyAll();
    await t.change("Contacts", t.nandi, { Mailing_Street: "31 Protea Close", Mailing_City: "Fynbos Park" });
    expect((await t.open(5001)).serviceAddress).toEqual({ line: "31 Protea Close", suburb: "Fynbos Park" });
    expect((await t.open(5002)).serviceAddress).toEqual({ line: "14 Kettle Lane", suburb: "Milkwood" });
  });

  it("of a company without a person belongs to the company", async () => {
    const t = await setup();
    const company = t.bigin.add("Accounts", { Account_Name: "Milkwood Rentals" });
    t.job({ Contact_Name: null, Account_Name: { id: company } });
    await t.copyAll();
    expect(await t.open(5001)).toMatchObject({ customer: { name: "Milkwood Rentals" }, payer: { name: "Milkwood Rentals" }, serviceAddress: { line: "", suburb: "" } });
  });

  it("sends nothing and looks nothing up", async () => {
    const t = await setup();
    t.visit(t.job({ Stage: "Today" }));
    const { sentEmails, ledger, distanceLookups } = t.h.deps.calls;
    const before = [sentEmails.length, ledger.length, distanceLookups.length];
    await t.copyAll();
    await t.quarter(4);
    expect([sentEmails.length, ledger.length, distanceLookups.length]).toEqual(before);
  });
});

describe("a job that is left out", () => {
  it("has no number, or a number that another job has", async () => {
    const t = await setup();
    const [here] = await t.get("/contacts?q=Nandi").then(async () => [(await t.call("POST", "/contacts", { kind: "person", name: "Already here", phones: ["083 555 0122"] })).body.contact]);
    const mine = (await t.call("POST", "/jobs", { customerId: here.id, serviceAddress: { line: "1", suburb: "" }, warranty: false, appliance: { type: "Oven" }, reportedFault: "Cold" })).body;
    t.job({ Deal_Name: "No number", Job_Number: null });
    t.job({ Deal_Name: "Twice A", Job_Number: "AR42" });
    t.job({ Deal_Name: "Twice B", Job_Number: "AR42" });
    t.job({ Deal_Name: "Taken here", Job_Number: `AR${mine.number}` });
    t.bigin.pageSize = 1; // so that the two are on different pages
    const expected = {
      noJobNumber: { total: 1, rows: [{ name: "No number", company: false, detail: "" }] },
      numberTwice: { total: 2, rows: [{ name: "Taken here", company: false, detail: "AR90001" }, { name: "Twice B", company: false, detail: "AR42" }] },
    };
    const check = await t.check();
    expect(check.report).toMatchObject({ ...expected, numberTwice: { total: 2 } });
    expect(check.last).toMatchObject({ jobs: 4, skipped: 3 });
    await t.act("start");
    expect((await t.finish()).report).toMatchObject(expected);
    expect(await t.open(mine.number)).toMatchObject({ customer: { name: "Already here" }, fromBigin: false });

    // Somebody gives it a number of its own in Bigin.
    const id = (await env.DB.prepare("SELECT bigin_id FROM bigin_note WHERE name = 'Twice B'").first<{ bigin_id: string }>())!.bigin_id;
    t.bigin.pageSize = 200;
    await t.change("Pipelines", id, { Job_Number: "AR43" });
    expect((await t.open(43)).fromBigin).toBe(true);
    expect((await t.get("/bigin-copy")).report.numberTwice.total).toBe(1);
  });

  it("has no contact, or one that was left out", async () => {
    const t = await setup();
    await t.call("POST", "/contacts", { kind: "person", name: "Peter One", phones: ["083 555 0122"] });
    await t.call("POST", "/contacts", { kind: "person", name: "Peter Two", phones: ["083 555 0122"] });
    const peter = t.bigin.add("Contacts", { Last_Name: "Peter", Mobile: "083 555 0122" });
    const job = t.job({ Deal_Name: "Job of Peter", Contact_Name: { id: peter, name: "Peter" } });
    t.job({ Deal_Name: "Job of nobody", Contact_Name: null });
    t.visit(job);
    for (const view of [await t.check(), await t.copyAll()]) {
      expect(view.report.noContact).toEqual({ total: 2, rows: [{ name: "Job of Peter", company: false, detail: "Peter" }, { name: "Job of nobody", company: false, detail: "" }] });
      expect(view.report.noJob).toEqual({ total: 1, rows: [{ name: "Made-up visit", company: false, detail: "2026-11-03" }] });
    }
  });
});

describe("a copied visit", () => {
  it("has a day, no time, a technician and what was written", async () => {
    const t = await setup();
    const tumi = await t.tech();
    const job = t.job({ Stage: "Today" });
    t.visit(job, { Start_DateTime: "2026-10-01T09:00:00+02:00", ServiceREport: "Fitted a seal.", Repair_Status: "Parts needed", Required_Parts: "Hinge" });
    t.visit(job, { Owner: { name: "Tumi Example", email: "TUMI@example.co.za" } });
    const view = await t.copyAll();
    expect(view).toMatchObject({ copied: { jobs: 1, visits: 2 }, last: { visits: 2 }, report: { unknownTechnician: { total: 0 } } });
    const [first, next] = await t.visits(5001);
    expect(first).toMatchObject({ date: "2026-10-01", status: "Done", technician: { id: tumi.id, name: "Tumi" }, closeOut: { workNotes: "Fitted a seal.\nParts needed: Hinge\nResult in Bigin: Assessed - Parts needed" } });
    expect(next).toMatchObject({ date: "2026-11-03", status: "Planned", technician: { id: tumi.id } });

    // The technician sees it on the day, with the earlier visit, and writes it up in Bigin for now.
    expect(await t.get("/my/visits?date=2026-11-03", tumi.cookie)).toEqual([expect.objectContaining({ id: next.id, jobNumber: 5001 })]);
    expect(await t.get("/my/jobs/AR5001", tumi.cookie)).toMatchObject({ fromBigin: true, visits: [{ id: next.id, mine: true }, { date: "2026-10-01", technicianName: "Tumi" }] });
    expect(await t.get("/my/jobs", tumi.cookie)).toEqual([expect.objectContaining({ number: 5001 })]);
  });

  it("of somebody without a login keeps their name, until they have one", async () => {
    const t = await setup();
    const job = t.job({ Stage: "Today" });
    t.visit(job, { Owner: { name: "Old Hand", email: "old@example.co.za" } });
    t.visit(job, { Owner: null });
    const view = await t.copyAll();
    expect(view.report.unknownTechnician).toEqual({ total: 2, rows: [{ word: "Nobody", count: 1 }, { word: "Old Hand", count: 1 }] });
    expect((await t.visits(5001)).map((v: any) => v.technician.name).sort()).toEqual(["Nobody", "Old Hand"]);
    const board = await t.get("/schedule?from=2026-11-03&to=2026-11-03");
    expect(board.technicians.map((x: any) => x.name)).toEqual(["Nobody", "Old Hand"]);
    expect(board.visits.map((v: any) => v.technicianId).sort()).toEqual(["bigin:Nobody", "bigin:Old Hand"]);
    // Nobody can sign in as the copy, and no list of people shows it.
    expect((await t.get("/users")).map((u: any) => u.name)).not.toContain("Bigin copy");
    expect((await t.call("PATCH", "/users/bigin-copy:happy-appliances", { active: true })).status).toBe(404);

    const old = await t.tech("Old Hand", "old@example.co.za");
    await t.again();
    expect((await t.visits(5001)).map((v: any) => v.technician.id)).toContain(old.id);
  });

  it("goes when it is deleted in Bigin, and a deleted job is listed for a person to decide", async () => {
    const t = await setup();
    const job = t.job({ Stage: "Today" });
    const [gone, stays] = [t.visit(job), t.visit(job)];
    await t.copyAll();
    expect(await t.visits(5001)).toHaveLength(2);
    t.clock.advanceMinutes(30);
    t.bigin.remove("Events", gone);
    await t.quarter(3);
    expect(await t.visits(5001)).toHaveLength(1);
    t.bigin.remove("Pipelines", job);
    await t.quarter(4);
    expect((await t.get("/bigin-copy")).report.jobDeleted).toEqual({ total: 1, rows: [{ name: "AR5001", company: false, detail: "In progress" }] });
    expect((await t.open(5001)).status).toBe("In progress");
    expect(stays).toBeTruthy();
  });

  it("without a job here is listed: a meeting, or a day that can't be read", async () => {
    const t = await setup();
    t.visit(null, { Event_Title: "Team meeting" });
    t.visit(t.job(), { Event_Title: "No day", Start_DateTime: null });
    const view = await t.copyAll();
    expect(view.last).toMatchObject({ visits: 2, skipped: 2 });
    expect(view.report.noJob.rows).toEqual([{ name: "No day", company: false, detail: "No day" }, { name: "Team meeting", company: false, detail: "2026-11-03" }]);
  });

  it("the copy still ends when Bigin won't say what was deleted, and says so", async () => {
    const t = await setup();
    t.job();
    await t.check();
    await t.act("start");
    while ((await env.DB.prepare("SELECT module FROM bigin_run WHERE trial = 0").first<{ module: string }>())!.module !== "Deleted visits") await t.act("step");
    t.bigin.failNext(2, { retryable: false, message: "Bigin: no permission (NO_PERMISSION)" });
    expect(await t.finish()).toMatchObject({ copied: { jobs: 1 }, last: { check: false, jobs: 1, lastError: "Bigin: no permission (NO_PERMISSION)" } });
  });
});

describe("run twice", () => {
  it("changes nothing, on the schedule or when everything is read again", async () => {
    const t = await setup();
    for (let i = 0; i < 5; i++) t.visit(t.job({ Stage: i % 2 ? "Today" : "Parts Ordered", Client: "SMEG" }));
    t.bigin.pageSize = 2;
    const { last } = await t.copyAll();
    expect(last).toMatchObject({ jobs: 5, visits: 5, people: 1, added: 11, same: 0, skipped: 0 });
    const before = await work();
    await t.quarter(4);
    expect(await work()).toEqual(before);
    expect((await t.again()).last).toMatchObject({ jobs: 5, visits: 5, added: 0, changed: 0, same: 11 });
    expect(await work()).toEqual(before);
  });

  it("a check says what a copy would do, and adds nothing", async () => {
    const t = await setup();
    for (let i = 0; i < 5; i++) t.visit(t.job());
    t.bigin.pageSize = 2;
    const before = await work();
    const view = await t.check();
    expect(view).toMatchObject({ on: false, copied: { jobs: 0, visits: 0 }, last: { check: true, jobs: 5, visits: 5, people: 1, added: 11, skipped: 0 } });
    expect(await work()).toEqual(before);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM bigin_seen").first<{ n: number }>())!.n).toBe(0);
    expect(t.h.deps.calls.crm.every((c) => "module" in c)).toBe(true); // it doesn't ask what was deleted
  });
});

describe("a job from Bigin is read-only here", () => {
  it("for the office and the technician, whatever they try", async () => {
    const t = await setup();
    const tumi = await t.tech();
    const biginJob = t.job({ Stage: "Parts Ordered" });
    t.visit(biginJob);
    await t.copyAll();
    const job = await t.open(5001);
    const [visit] = await t.visits(5001);
    const before = await work();
    const tries: [string, string, object, string?][] = [
      ["POST", `/jobs/${job.id}/transition`, { to: "To check" }],
      ["POST", `/jobs/${job.id}/step`, { step: "takenToWorkshop" }],
      ["PATCH", `/jobs/${job.id}`, { reportedFault: "Changed" }],
      ["POST", `/jobs/${job.id}/visits`, { technicianId: tumi.id, date: TODAY }],
      ["POST", `/jobs/${job.id}/parts`, { description: "X" }],
      ["POST", `/jobs/${job.id}/parts/move`, { from: "Ordered", to: "Arrived" }],
      ["PATCH", `/parts/bigin-${job.id}`, { supplier: "X" }],
      ["POST", `/parts/bigin-${job.id}/wrong`, {}],
      ["DELETE", `/parts/bigin-${job.id}`, {}],
      ["PATCH", `/visits/${visit.id}`, { date: TODAY }],
      ["POST", `/visits/${visit.id}/move`, { to: "earlier" }],
      ["DELETE", `/visits/${visit.id}`, {}],
      ["POST", `/my/visits/${visit.id}/close-out`, { result: "Finished", workNotes: "x" }, tumi.cookie],
      ["DELETE", `/my/jobs/${job.id}/photos/x`, {}, tumi.cookie],
      ["PUT", `/my/jobs/${job.id}/photos/${crypto.randomUUID()}?kind=plate`, {}, tumi.cookie],
      ["PUT", `/jobs/${job.id}/photos/${crypto.randomUUID()}?kind=plate`, {}],
      ["PUT", `/jobs/${job.id}/assigned`, { who: tumi.id }],
    ];
    for (const [method, path, body, cookie] of tries) {
      const res = await t.call(method, path, body, cookie);
      expect([path, res.status, res.body]).toEqual([path, 409, { error: "change_in_bigin" }]);
    }
    // A to-do changes nothing about the job, so it may have one.
    expect((await t.call("POST", "/todos", { what: "Phone about the keys", who: tumi.id, job: job.id })).status).toBe(201);
    expect(await work()).toEqual(before);
  });
});

describe("Work on this job here", () => {
  it("ends the copy for that one job, and the rest goes on", async () => {
    const t = await setup();
    const tumi = await t.tech();
    const [mine, other] = [t.job({ Stage: "Parts Ordered" }), t.job()];
    const visit = t.visit(mine, { Owner: { name: "Old Hand", email: "old@example.co.za" } });
    await t.copyAll();
    const { id } = await t.open(5001);
    const res = await t.call("POST", `/jobs/${id}/work-here`);
    expect(res.body).toMatchObject({ fromBigin: false, status: "Waiting for parts" });
    await t.call("POST", `/jobs/${id}/work-here`); // pressing it twice does nothing more
    expect((await t.get(`/jobs/${id}/timeline`)).filter((e: any) => e.kind === "bigin")).toEqual([expect.objectContaining({ by: "Owner", note: "Worked on here from now on. Changes in Bigin no longer reach this job" })]);

    // It is an ordinary job now.
    const [planned] = await t.visits(5001);
    const moved = await t.call("PATCH", `/visits/${planned.id}`, { technicianId: tumi.id, date: TODAY });
    expect(moved.body).toMatchObject({ technician: { id: tumi.id, name: "Tumi" } });
    const part = (await t.get("/parts?status=Ordered")).parts[0];
    expect(part).toMatchObject({ jobNumber: 5001, description: "Parts from Bigin", fromBigin: false });
    await t.call("PATCH", `/parts/${part.id}`, { description: "Seal", supplier: "X" });
    await t.call("POST", `/jobs/${id}/transition`, { to: "To check" });
    const before = await work();
    const about = (rows: any[]) => rows.map((table: any[]) => table.filter((r) => [r.id, r.job_id].includes(id)));

    // Everything about it changes in Bigin: the job, its visit, a new visit, its contact, and then it is deleted.
    t.clock.advanceMinutes(30);
    t.bigin.change("Pipelines", mine, { Stage: "Closed Won", Description: "Changed" });
    t.bigin.change("Events", visit, { Repair_Status: "Repair Complete" });
    t.visit(mine);
    t.bigin.change("Contacts", t.nandi, { Mailing_Street: "31 Protea Close" });
    t.bigin.change("Pipelines", other, { Description: "Changed" });
    await t.quarter(3);
    await t.again();
    t.bigin.remove("Pipelines", mine);
    t.bigin.remove("Events", visit);
    const view = await t.again();
    expect(about(await work())).toEqual(about(before));
    expect(await t.open(5002)).toMatchObject({ reportedFault: "Changed", serviceAddress: { line: "31 Protea Close" } });
    expect(view.report.jobDeleted.total).toBe(0);
  });

  it("an approved quote waits for the parts that Bigin knew of", async () => {
    const t = await setup();
    t.job({ Stage: "Proposal/Price Quote" });
    await t.copyAll();
    const { id } = await t.open(5001);
    await t.call("POST", `/jobs/${id}/work-here`);
    expect((await t.call("POST", `/jobs/${id}/step`, { step: "approved" })).body.status).toBe("Waiting for parts");
    expect(await partsOf(t)).toEqual([["Parts from Bigin", "Approved"]]);
  });

  it("is for the office, on a job that is there", async () => {
    const t = await setup();
    const tumi = await t.tech();
    t.job();
    await t.copyAll();
    const { id } = await t.open(5001);
    expect((await t.call("POST", `/jobs/${id}/work-here`, {}, tumi.cookie)).status).toBe(403);
    expect((await t.call("POST", "/jobs/nothing/work-here")).status).toBe(404);
    expect((await t.open(5001)).fromBigin).toBe(true);
  });
});

describe("within Cloudflare's limits", () => {
  it("copies full pages of long records", async () => {
    const t = await setup();
    for (let i = 0; i < 200; i++) t.visit(t.job({ Description: "x".repeat(9000), ServiceReport: "y".repeat(2000), Make: `Make ${i}` }), { ServiceREport: "z".repeat(2000) });
    expect((await t.copyAll()).last).toMatchObject({ jobs: 200, visits: 200, added: 401, skipped: 0 });
    expect(await t.open(5200)).toMatchObject({ reportedFault: "x".repeat(9000) });
  });

  it("takes no more than 50 queries in a scheduled run, and a usual pass takes two", async () => {
    const t = await setup();
    const jobs = Array.from({ length: 30 }, () => t.job({ Stage: "Today" }));
    for (const job of jobs) t.visit(job);
    await t.copyAll();
    t.clock.advanceMinutes(30);
    // A bit of everything changes.
    t.bigin.change("Accounts", "new", { id: "new", Account_Name: "Milkwood Rentals" });
    t.bigin.change("Contacts", t.nandi, { Mobile: "072 555 014" });
    for (const job of jobs.slice(0, 5)) t.bigin.change("Pipelines", job, { Make: "Acme", Client: "Lantern Homes" });
    t.visit(jobs[9]!, { Owner: null });
    t.bigin.remove("Events", t.visit(jobs[8]!));
    t.bigin.remove("Pipelines", jobs[7]!);

    let queries = 0;
    const counted = (s: D1PreparedStatement): D1PreparedStatement =>
      new Proxy(s, {
        get: (o, k) => {
          const f = Reflect.get(o, k);
          if (typeof f !== "function") return f;
          return (...args: unknown[]) => {
            if (k === "bind") return counted(f.apply(o, args));
            queries++;
            return f.apply(o, args);
          };
        },
      });
    const plain = new WeakMap<object, D1PreparedStatement>();
    const DB = new Proxy(env.DB, {
      get: (o, k) => {
        if (k === "batch") return (list: D1PreparedStatement[]) => ((queries += list.length), o.batch(list.map((s) => plain.get(s) ?? s)));
        if (k === "prepare") return (sql: string) => track(o.prepare(sql));
        return Reflect.get(o, k).bind(o);
      },
    });
    const track = (s: D1PreparedStatement): D1PreparedStatement => {
      const p = counted(s);
      const wrapped = new Proxy(p, { get: (o, k) => (k === "bind" ? (...args: unknown[]) => track(s.bind(...args)) : Reflect.get(o, k)) });
      plain.set(wrapped, s);
      return wrapped;
    };
    const took: number[] = [];
    for (let i = 0; i < 4; i++) {
      t.clock.advanceMinutes(15);
      queries = 0;
      await runScheduled(EVERY_15_MINUTES, { ...env, DB }, t.h.deps);
      took.push(queries);
      if ((await t.get("/bigin-copy")).running === null) break;
    }
    expect(took).toHaveLength(2);
    // Asking Bigin takes up to three more for its access token.
    expect(Math.max(...took)).toBeLessThanOrEqual(45);
    expect((await t.get("/bigin-copy")).last).toMatchObject({ check: false, everything: false, lastError: null });
    expect((await t.get("/bigin-copy")).report.jobDeleted.total).toBe(1);
  });
});
