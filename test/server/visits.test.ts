import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const h = harness();
  const cookie = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown) => h.call(method, path, body, cookie);
  const tech = async (name: string) => (await call("POST", "/api/users", { name, email: `${name.toLowerCase()}@example.co.za`, role: "technician" })).body;
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = async (more: Record<string, unknown> = {}) =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        leadChannel: "Repeat",
        warranty: false,
        feeBeforeVisit: false,
        appliance: { type: "Oven" },
        reportedFault: "Not heating",
        ...more,
      })
    ).body;
  const schedule = (jobId: string, body: Record<string, unknown>) => call("POST", `/api/jobs/${jobId}/visits`, body);
  return { h, cookie, call, tech, newJob, schedule };
}

describe("scheduling a Visit", () => {
  it("books a Technician, date and time slot, and moves the Job to In progress", async () => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const job = await newJob();

    const res = await schedule(job.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" });

    expect(res.status).toBe(201);
    expect(res.body.visit).toMatchObject({
      jobId: job.id,
      technician: { id: techOne.id, name: "TechOne" },
      date: "2026-12-03",
      startTime: "08:00",
      durationMinutes: 120,
      status: "Scheduled",
    });
    expect(res.body.warnings).toEqual([]);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("In progress");
  });

  it("asks first when the client hasn't paid the fee, and then books it anyway", async () => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const slot = { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" };
    const [paid, unpaid] = [await newJob({ feeBeforeVisit: true }), await newJob({ feeBeforeVisit: true })];

    expect((await schedule(paid.id, slot)).body).toEqual({ error: "fee_not_paid" });
    await call("POST", `/api/jobs/${paid.id}/step`, { step: "feePaid" });
    expect((await schedule(paid.id, slot)).status).toBe(201);
    expect((await schedule(unpaid.id, { ...slot, withoutFee: true })).status).toBe(201);
    expect((await call("GET", `/api/jobs/${unpaid.id}`)).body).toMatchObject({ status: "In progress", labels: [], feePaidAt: null });
  });

  it("adds a follow-up Visit to the same Job and lists Visits in order", async () => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const job = await newJob();
    await schedule(job.id, { technicianId: techOne.id, date: "2026-12-10", startTime: "10:00" });
    await schedule(job.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" });

    const visits = (await call("GET", `/api/jobs/${job.id}/visits`)).body;

    expect(visits.map((v: { date: string }) => v.date)).toEqual(["2026-12-03", "2026-12-10"]);
  });

  it("brings a Job waiting for parts back to In progress when the return Visit is booked", async () => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const job = await newJob();
    await call("POST", `/api/jobs/${job.id}/transition`, { to: "Waiting for parts" });

    await schedule(job.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" });

    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("In progress");
  });

  it("warns, but still books, when the Technician already has an overlapping Visit", async () => {
    const { tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const first = await newJob();
    const second = await newJob();
    const booked = await schedule(first.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00", durationMinutes: 120 });

    const res = await schedule(second.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "09:00" });
    const noClash = await schedule(second.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "11:00" });

    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual([{ visitId: booked.body.visit.id, jobNumber: first.number, startTime: "08:00", endTime: "10:00" }]);
    expect(noClash.body.warnings).toEqual([]);
  });

  it.each([
    ["no Technician", { technicianId: undefined }, "technician_required"],
    ["an Office user as Technician", { technicianId: "OWNER" }, "technician_required"],
    ["a bad date", { date: "2026-02-30" }, "invalid_date"],
    ["a bad time", { startTime: "25:00" }, "invalid_time"],
    ["a silly duration", { durationMinutes: 0 }, "invalid_duration"],
  ])("refuses a Visit with %s", async (_n, overrides, error) => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const job = await newJob();
    const me = (await call("GET", "/api/me")).body;
    const body = { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00", ...overrides };
    if (body.technicianId === "OWNER") body.technicianId = me.id;

    const res = await schedule(job.id, body);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("refuses Visits on a closed Job", async () => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const job = await newJob();
    await call("POST", `/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Cancelled" });

    const res = await schedule(job.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" });

    expect(res.body.error).toBe("job_not_open");
  });
});

describe("moving and reassigning a Visit", () => {
  it("moves a Visit to another Technician and time, and records the change on the Job timeline", async () => {
    const { h, call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const techTwo = await tech("TechTwo");
    const job = await newJob();
    const visit = (await schedule(job.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" })).body.visit;
    h.deps.clock.advanceMinutes(1);

    const res = await call("PATCH", `/api/visits/${visit.id}`, { technicianId: techTwo.id, date: "2026-12-04", startTime: "13:00" });

    expect(res.status).toBe(200);
    expect(res.body.visit).toMatchObject({ technician: { name: "TechTwo" }, date: "2026-12-04", startTime: "13:00" });
    const timeline = (await call("GET", `/api/jobs/${job.id}/timeline`)).body;
    expect(timeline.map((e: { kind: string; note: string | null }) => [e.kind, e.note])).toEqual([
      ["status", null],
      ["visit", "Visit booked: Thu 3 Dec 08:00 with TechOne"],
      ["status", null],
      ["visit", "Visit moved: Thu 3 Dec 08:00 with TechOne → Fri 4 Dec 13:00 with TechTwo"],
    ]);
  });

  it("warns about overlaps when moving, ignoring the Visit itself", async () => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const job = await newJob();
    const visit = (await schedule(job.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" })).body.visit;

    const res = await call("PATCH", `/api/visits/${visit.id}`, { startTime: "09:00" });

    expect(res.body.warnings).toEqual([]);
  });

  it("returns 404 for an unknown Visit", async () => {
    const { call } = await setup();
    expect((await call("PATCH", "/api/visits/missing", { startTime: "09:00" })).status).toBe(404);
  });
});

describe("the board", () => {
  it("shows each active Technician's Visits for a date range", async () => {
    const { call, tech, newJob, schedule } = await setup();
    const techOne = await tech("TechOne");
    const techTwo = await tech("TechTwo");
    const job = await newJob();
    await schedule(job.id, { technicianId: techOne.id, date: "2026-12-03", startTime: "08:00" });
    await schedule(job.id, { technicianId: techTwo.id, date: "2026-12-05", startTime: "10:00" });
    await schedule(job.id, { technicianId: techTwo.id, date: "2026-12-12", startTime: "10:00" });

    const res = await call("GET", "/api/schedule?from=2026-12-01&to=2026-12-07");

    expect(res.body.technicians).toEqual([
      { id: techOne.id, name: "TechOne" },
      { id: techTwo.id, name: "TechTwo" },
    ]);
    expect(res.body.visits).toEqual([
      expect.objectContaining({ technicianId: techOne.id, date: "2026-12-03", startTime: "08:00", jobNumber: job.number, customerName: "Nandi Example", suburb: "Milkwood", applianceType: "Oven", status: "Scheduled" }),
      expect.objectContaining({ technicianId: techTwo.id, date: "2026-12-05", startTime: "10:00" }),
    ]);
  });

  it("is Office only", async () => {
    const { h, tech } = await setup();
    await tech("TechOne");
    const t = await h.signIn("techone@example.co.za");

    expect((await h.call("GET", "/api/schedule?from=2026-12-01&to=2026-12-07", undefined, t)).status).toBe(403);
  });
});
