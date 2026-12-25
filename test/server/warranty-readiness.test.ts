import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

const here = { lat: -34.5000, lng: 18.5000, accuracyMeters: 12 };

/** The test clock starts at 2026-11-02 10:00 in Cape Town. */
async function setup() {
  const h = harness({ warranty: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const tech = (await call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
  const techCookie = await h.signIn("techone@example.co.za");
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;

  const newJob = async (overrides: Record<string, unknown> = {}) =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        leadChannel: "Repeat",
        warranty: true,
        partnerReference: "000052",
        appliance: { type: "Oven", brand: "SMEG", serialNumber: "abc123", purchaseDate: "2025-06-01" },
        reportedFault: "Not heating",
        ...overrides,
      })
    ).body;

  /** Books a Visit on `date` and has the Technician finish it. */
  const finishVisit = async (jobId: string, date: string) => {
    const visit = (await call("POST", `/api/jobs/${jobId}/visits`, { technicianId: tech.id, date, startTime: "08:00" })).body.visit;
    for (const to of ["On my way", "On site"]) await call("POST", `/api/my/visits/${visit.id}/status`, { to, location: here }, techCookie);
    await call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Replaced element", location: here }, techCookie);
    return visit;
  };
  const warranty = (jobId: string) => call("GET", `/api/jobs/${jobId}/warranty`);
  const update = (jobId: string, body: Record<string, unknown>) => call("PATCH", `/api/jobs/${jobId}/warranty`, body);
  const move = (jobId: string, to: string) => call("POST", `/api/jobs/${jobId}/transition`, { to, reason: "Repaired" });
  const overview = async () => (await call("GET", "/api/warranty")).body;
  return { h, call, techCookie, newJob, finishVisit, warranty, update, move, overview };
}

describe("warranty details on a Job", () => {
  it("start unticked, with no Extras", async () => {
    const { newJob, warranty } = await setup();
    const job = await newJob();
    const res = await warranty(job.id);
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      jobNumber: job.number,
      sscClosedConfirmed: false,
      sparesReturned: false,
      exchange: false,
      unitReturned: false,
      extras: { amount: 0, note: null },
      serialNumber: "ABC123",
      purchaseDate: "2025-06-01",
      interventionDate: null,
      countdowns: { exchangeUnit: null, claimDeadline: null },
    });
  });

  it("can be ticked, with an Extras amount and note, and each change goes on the timeline", async () => {
    const { call, newJob, update } = await setup();
    const job = await newJob();
    const res = await update(job.id, { sscClosedConfirmed: true, sparesReturned: true, exchange: true, unitReturned: true, extrasAmount: 120.456, extrasNote: "  Toll gate  " });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ sscClosedConfirmed: true, sparesReturned: true, exchange: true, unitReturned: true, extras: { amount: 120.46, note: "Toll gate" } });
    const timeline = (await call("GET", `/api/jobs/${job.id}/timeline`)).body;
    expect(timeline.at(-1)).toMatchObject({
      kind: "warranty",
      by: "Owner",
      note: "SSC closed confirmed: yes; Spares returned: yes; Exchange unit: yes; Unit returned: yes; Extras: R120.46; Extras note changed",
    });
  });

  it("clears Unit returned when the Job is no longer an exchange", async () => {
    const { newJob, update } = await setup();
    const job = await newJob();
    await update(job.id, { exchange: true, unitReturned: true });
    expect((await update(job.id, { exchange: false })).body).toMatchObject({ exchange: false, unitReturned: false });
  });

  it("saves a serial number in capitals and a purchase date added later", async () => {
    const { newJob, update } = await setup();
    const job = await newJob({ appliance: { type: "Oven" } });
    expect((await update(job.id, { serialNumber: " SN000 0012 ", purchaseDate: "2025-01-31" })).body).toMatchObject({ serialNumber: "SN000 0012", purchaseDate: "2025-01-31" });
  });

  it("rejects bad values", async () => {
    const { newJob, update } = await setup();
    const job = await newJob();
    expect((await update(job.id, { sscClosedConfirmed: "yes" })).body).toEqual({ error: "invalid_flag" });
    expect((await update(job.id, { extrasAmount: -5 })).body).toEqual({ error: "invalid_extras_amount" });
    expect((await update(job.id, { purchaseDate: "2025-02-30" })).body).toEqual({ error: "invalid_purchase_date" });
  });

  it("exist on Warranty Jobs only", async () => {
    const { newJob, warranty, update } = await setup();
    const job = await newJob({ warranty: false });
    expect((await warranty(job.id)).body).toEqual({ error: "not_a_warranty_job" });
    expect((await update(job.id, { sscClosedConfirmed: true })).status).toBe(400);
    expect((await warranty("nope")).status).toBe(404);
  });

  it("are for the Office only", async () => {
    const { call, newJob, techCookie } = await setup();
    const job = await newJob();
    expect((await call("GET", `/api/jobs/${job.id}/warranty`, undefined, techCookie)).status).toBe(403);
    expect((await call("PATCH", `/api/jobs/${job.id}/warranty`, { sscClosedConfirmed: true }, techCookie)).status).toBe(403);
    expect((await call("GET", "/api/warranty", undefined, techCookie)).status).toBe(403);
  });
});

describe("moving to To submit to SMEG", () => {
  it("needs the serial number and purchase date", async () => {
    const { newJob, move, update } = await setup();
    const job = await newJob({ appliance: { type: "Oven", serialNumber: "ABC123" } });

    const blocked = await move(job.id, "To submit to SMEG");
    expect(blocked.status).toBe(400);
    expect(blocked.body).toEqual({ error: "serial_and_purchase_date_required" });

    await update(job.id, { purchaseDate: "2025-06-01" });
    const ok = await move(job.id, "To submit to SMEG");
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("To submit to SMEG");
  });

  it("then won't let them be removed", async () => {
    const { newJob, move, update } = await setup();
    const job = await newJob();
    await move(job.id, "To submit to SMEG");
    expect((await update(job.id, { serialNumber: "" })).body).toEqual({ error: "serial_and_purchase_date_required" });
  });
});

describe("countdowns", () => {
  it("count the claim deadline 60 days from the last finished Visit", async () => {
    const { newJob, finishVisit, warranty } = await setup();
    const job = await newJob();
    await finishVisit(job.id, "2026-10-01");
    await finishVisit(job.id, "2026-10-20");

    const s = (await warranty(job.id)).body;
    expect(s.interventionDate).toBe("2026-10-20");
    expect(s.countdowns).toEqual({ exchangeUnit: null, claimDeadline: { dueDate: "2026-12-19", daysLeft: 47, level: "ok" } });
  });

  it("ignore Visits not finished yet", async () => {
    const { call, newJob, warranty } = await setup();
    const job = await newJob();
    const techOne = (await call("GET", "/api/technicians")).body[0];
    await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: techOne.id, date: "2026-10-20", startTime: "08:00" });
    expect((await warranty(job.id)).body).toMatchObject({ interventionDate: null, countdowns: { claimDeadline: null } });
  });

  it("go amber 10 days before the claim deadline and red once it has passed", async () => {
    const { h, newJob, finishVisit, warranty } = await setup();
    const job = await newJob();
    await finishVisit(job.id, "2026-09-12"); // deadline 2026-11-11

    expect((await warranty(job.id)).body.countdowns.claimDeadline).toEqual({ dueDate: "2026-11-11", daysLeft: 9, level: "soon" });
    h.deps.clock.advanceDays(10);
    expect((await warranty(job.id)).body.countdowns.claimDeadline).toMatchObject({ daysLeft: -1, level: "overdue" });
  });

  it("count an exchange unit 14 days from the last Visit, amber at 3 days, until it is returned", async () => {
    const { newJob, finishVisit, warranty, update } = await setup();
    const job = await newJob();
    await finishVisit(job.id, "2026-10-22"); // due 2026-11-05
    await update(job.id, { exchange: true });

    expect((await warranty(job.id)).body.countdowns.exchangeUnit).toEqual({ dueDate: "2026-11-05", daysLeft: 3, level: "soon" });
    await update(job.id, { unitReturned: true });
    expect((await warranty(job.id)).body.countdowns.exchangeUnit).toBeNull();
  });

  it("stop once the Job is claimed", async () => {
    const { newJob, finishVisit, warranty, move } = await setup();
    const job = await newJob();
    await finishVisit(job.id, "2026-10-20");
    await move(job.id, "To submit to SMEG");
    await move(job.id, "Closed");
    expect((await warranty(job.id)).body.countdowns.claimDeadline).toBeNull();
  });
});

describe("the Office overview", () => {
  async function scenario() {
    const s = await setup();
    // Ready and claimable, apart from travel km (not built yet): blocked only by "Missing km".
    const a = await s.newJob({ partnerReference: "000011" });
    await s.finishVisit(a.id, "2026-10-28");
    await s.update(a.id, { sscClosedConfirmed: true, sparesReturned: true });
    await s.move(a.id, "To submit to SMEG");
    // Ready to claim, but SSC not confirmed and no ticket number.
    const b = await s.newJob({ partnerReference: null });
    await s.finishVisit(b.id, "2026-09-08"); // claim deadline 2026-11-07: 5 days left
    await s.move(b.id, "To submit to SMEG");
    // Not ready to claim yet: not on the list, but its exchange unit is overdue.
    const c = await s.newJob({ partnerReference: "000013" });
    await s.finishVisit(c.id, "2026-10-15"); // exchange due 2026-10-29
    await s.update(c.id, { exchange: true });
    // A Private Job never appears.
    await s.newJob({ warranty: false });
    return { ...s, a, b, c };
  }

  it("lists every Warranty Job waiting for the claim that can't be claimed, with the reasons", async () => {
    const { overview, a, b } = await scenario();
    const o = await overview();
    expect(o.checkBeforeAdding.map((j: { jobId: string; notClaimableBecause: string[] }) => [j.jobId, j.notClaimableBecause])).toEqual([
      [a.id, ["Missing km"]],
      [b.id, ["Missing SMEG ticket number", "SSC not closed confirmed", "Spares not returned", "Missing km"]],
    ]);
  });

  it("counts what is ready, what is blocked and the deadlines this week", async () => {
    const { overview } = await scenario();
    expect((await overview()).counts).toEqual({ readyToClaim: 0, blocked: 2, deadlinesThisWeek: 1, overdue: 1 });
  });

  it("lists deadlines soonest first, overdue at the top", async () => {
    const { overview, b, c } = await scenario();
    const d = (await overview()).deadlines;
    expect(d.map((j: { jobId: string }) => j.jobId)).toEqual([c.id, b.id]);
    expect(d[0].countdowns.exchangeUnit).toMatchObject({ level: "overdue", daysLeft: -4 });
    expect(d[1].countdowns.claimDeadline).toMatchObject({ level: "soon", daysLeft: 5 });
  });
});
