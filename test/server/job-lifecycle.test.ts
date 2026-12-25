import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const h = harness();
  const cookie = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown) => h.call(method, path, body, cookie);
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = async (warranty = false) =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        leadChannel: "Repeat",
        warranty,
        // A Warranty Job needs these before it can be Ready to claim (see warranty-readiness.test.ts).
        appliance: { type: "Oven", serialNumber: "ABC123", purchaseDate: "2025-06-01" },
        reportedFault: "Not heating",
      })
    ).body;
  const move = (id: string, to: string, extra: Record<string, unknown> = {}) => call("POST", `/api/jobs/${id}/transition`, { to, ...extra });
  return { h, cookie, call, newJob, move };
}

async function walk(move: (id: string, to: string, extra?: Record<string, unknown>) => Promise<{ status: number; body: any }>, id: string, steps: string[]) {
  for (const to of steps) {
    const res = await move(id, to);
    if (res.status !== 200) throw new Error(`Move to ${to} failed: ${JSON.stringify(res.body)}`);
  }
}

describe("moving a Job through its statuses", () => {
  it("takes a Private Job from New to Invoiced, then Closed as Repaired", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(false);
    await walk(move, job.id, ["Scheduled", "Awaiting quote approval", "Awaiting parts", "Scheduled", "Ready to invoice", "Invoiced"]);

    const res = await move(job.id, "Closed", { outcome: "Repaired" });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "Closed", outcome: "Repaired", nextStatuses: [] });
  });

  it("takes a Warranty Job through Ready to claim and Claimed", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(true);
    await walk(move, job.id, ["Scheduled", "Ready to claim", "Claimed"]);

    expect((await move(job.id, "Closed", { outcome: "Repaired" })).body.status).toBe("Closed");
  });

  it("lets an unpaid claim go back to Ready to claim", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(true);
    await walk(move, job.id, ["Scheduled", "Ready to claim", "Claimed"]);

    expect((await move(job.id, "Ready to claim")).status).toBe(200);
  });

  it.each([
    ["a Private Job", false, "Ready to claim"],
    ["a Private Job", false, "Claimed"],
    ["a Warranty Job", true, "Ready to invoice"],
    ["a Warranty Job", true, "Awaiting quote approval"],
  ])("does not let %s go to %s", async (_n, warranty, to) => {
    const { newJob, move } = await setup();
    const job = await newJob(warranty);
    await walk(move, job.id, ["Scheduled"]);

    const res = await move(job.id, to);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("transition_not_allowed");
  });

  it("refuses jumps that skip steps, such as New straight to Invoiced", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(false);

    expect((await move(job.id, "Invoiced")).body.error).toBe("transition_not_allowed");
    expect((await move(job.id, "Made up status")).body.error).toBe("transition_not_allowed");
  });

  it("tells the Office which moves are allowed next", async () => {
    const { newJob } = await setup();
    const job = await newJob(false);

    expect(job.nextStatuses).toEqual(["Scheduled", "Awaiting quote approval", "Awaiting parts", "Ready to invoice", "Closed", "Cancelled"]);
  });
});

describe("closing and cancelling", () => {
  it("requires an outcome to close", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(false);
    await walk(move, job.id, ["Scheduled", "Ready to invoice", "Invoiced"]);

    expect((await move(job.id, "Closed")).body.error).toBe("outcome_required");
    expect((await move(job.id, "Closed", { outcome: "Fixed-ish" })).body.error).toBe("outcome_required");
  });

  it("only closes as Repaired once invoiced or claimed", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(false);

    expect((await move(job.id, "Closed", { outcome: "Repaired" })).body.error).toBe("transition_not_allowed");
  });

  it.each(["Beyond economic repair", "Quote declined"])("closes an open Job early as %s", async (outcome) => {
    const { newJob, move } = await setup();
    const job = await newJob(false);
    await walk(move, job.id, ["Scheduled", "Awaiting quote approval"]);

    const res = await move(job.id, "Closed", { outcome });

    expect(res.body).toMatchObject({ status: "Closed", outcome });
  });

  it("cancels from any open status, recording Cancelled as the outcome", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(true);
    await walk(move, job.id, ["Scheduled", "Awaiting parts"]);

    const res = await move(job.id, "Cancelled", { note: "Customer bought a new oven" });

    expect(res.body).toMatchObject({ status: "Cancelled", outcome: "Cancelled", nextStatuses: [] });
  });

  it("does not move a Job once it is Closed or Cancelled", async () => {
    const { newJob, move } = await setup();
    const job = await newJob(false);
    await move(job.id, "Cancelled");

    expect((await move(job.id, "Scheduled")).body.error).toBe("transition_not_allowed");
  });
});

describe("the timeline", () => {
  it("records who moved the Job, when, from and to, with any note", async () => {
    const { h, call, newJob, move } = await setup();
    const job = await newJob(false);
    h.deps.clock.advanceMinutes(5);
    await move(job.id, "Scheduled");
    h.deps.clock.advanceMinutes(5);
    await move(job.id, "Cancelled", { note: "Customer cancelled" });

    const res = await call("GET", `/api/jobs/${job.id}/timeline`);

    const t0 = job.createdAt;
    expect(res.body).toEqual([
      { kind: "status", at: t0, by: "Owner", from: null, to: "New", outcome: null, note: null },
      { kind: "status", at: t0 + 5 * 60_000, by: "Owner", from: "New", to: "Scheduled", outcome: null, note: null },
      { kind: "status", at: t0 + 10 * 60_000, by: "Owner", from: "Scheduled", to: "Cancelled", outcome: "Cancelled", note: "Customer cancelled" },
    ]);
  });
});

describe("the Job list", () => {
  it("lists Jobs newest first, filterable by status", async () => {
    const { call, newJob, move } = await setup();
    const a = await newJob(false);
    const b = await newJob(true);
    const c = await newJob(false);
    await move(b.id, "Scheduled");
    await move(c.id, "Cancelled");

    const all = await call("GET", "/api/jobs");
    const scheduled = await call("GET", "/api/jobs?status=Scheduled");
    const open = await call("GET", "/api/jobs?open=true");
    const two = await call("GET", "/api/jobs?status=New&status=Scheduled");

    expect(all.body.map((j: { number: number }) => j.number)).toEqual([1003, 1002, 1001]);
    expect(all.body[0]).toMatchObject({ id: c.id, number: 1003, status: "Cancelled", customerName: "Nandi Example", applianceType: "Oven", warranty: false, serviceSuburb: "Milkwood" });
    expect(scheduled.body.map((j: { id: string }) => j.id)).toEqual([b.id]);
    expect(open.body.map((j: { id: string }) => j.id)).toEqual([b.id, a.id]);
    expect(two.body.map((j: { id: string }) => j.id)).toEqual([b.id, a.id]);
  });

  it("is Office only", async () => {
    const { h, cookie } = await setup();
    await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, cookie);
    const tech = await h.signIn("tech@example.co.za");

    expect((await h.call("GET", "/api/jobs", undefined, tech)).status).toBe(403);
  });
});
