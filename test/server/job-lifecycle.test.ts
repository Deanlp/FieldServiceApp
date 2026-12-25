import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const base = harness();
  const owner = await base.setupOwner();
  const technician = (await base.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, owner)).body;
  const tech = await base.signIn("tech@example.co.za");
  const h = { ...base, owner, tech };
  const call = (method: string, path: string, body?: unknown) => h.call(method, path, body, owner);
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = async (more: Record<string, unknown> = {}) =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        leadChannel: "Repeat",
        warranty: false,
        appliance: { type: "Oven" },
        reportedFault: "Not heating",
        ...more,
      })
    ).body;
  const move = (id: string, to: string, extra: Record<string, unknown> = {}) => call("POST", `/api/jobs/${id}/transition`, { to, ...extra });
  const step = (id: string, name: string, extra: Record<string, unknown> = {}) => call("POST", `/api/jobs/${id}/step`, { step: name, ...extra });
  /** The status, then the labels beside it. */
  const see = async (id: string) => {
    const { status, labels } = (await call("GET", `/api/jobs/${id}`)).body;
    return [status, ...labels];
  };
  let visit = "";
  const book = async (id: string) => {
    visit = (await call("POST", `/api/jobs/${id}/visits`, { technicianId: technician.id, date: DAY, startTime: "08:00" })).body.visit.id;
  };
  /** The Technician finishes the booked Visit, with the parts it still needs. */
  const report = async (partsNeeded: unknown[] = []) => {
    for (const to of ["On my way", "On site"]) await h.call("POST", `/api/my/visits/${visit}/status`, { to }, tech);
    return h.call("POST", `/api/my/visits/${visit}/close-out`, { workNotes: "Looked at it", partsNeeded }, tech);
  };
  return { h, call, newJob, move, step, see, book, report };
}

const DAY = "2026-11-02"; // the test clock starts here

describe("a Job from start to finish", () => {
  it("client pays: fee, visit, quote, parts, return visit, closed", async () => {
    const { h, newJob, step, see, book, report } = await setup();
    const job = await newJob({ warranty: false });
    const trail: unknown[] = [await see(job.id)];
    const note = async () => trail.push(await see(job.id));

    await step(job.id, "feePaid"); await note();
    await book(job.id); await note();
    await report([{ partNumber: "000111", description: "Element", quantity: 1 }]); await note();
    await step(job.id, "quoteSent"); await note();
    await step(job.id, "approved"); await note();
    const { needed } = (await h.call("GET", `/api/jobs/${job.id}/parts-orders`, undefined, h.owner)).body;
    const { orders } = (await h.call("POST", `/api/jobs/${job.id}/parts-orders`, { supplier: "Made-up Spares", parts: [{ partNumber: "000111", description: "Element", quantity: 1, visitPartId: needed[0].id }] }, h.owner)).body;
    await note();
    await h.call("PATCH", `/api/parts-orders/${orders[0].id}`, { arrived: true }, h.owner); await note();
    await book(job.id); await note();
    await report(); await note();
    expect((await step(job.id, "checked")).body).toMatchObject({ status: "Closed", labels: [], closingReason: "Repaired", closedOn: DAY });

    expect(trail).toEqual([
      ["To book", "Waiting for fee"], ["To book"], ["In progress"], ["To check"], ["Waiting for approval"],
      ["Waiting for parts"], ["Waiting for parts"], ["To book"], ["In progress"], ["To check"],
    ]);
  });

  it("SMEG warranty: no fee, visit, checked, in the claim, closed", async () => {
    const { newJob, step, see, book, report } = await setup();
    const job = await newJob({ warranty: true });
    expect(await see(job.id)).toEqual(["To book"]);
    await book(job.id);
    await report();

    expect((await step(job.id, "checked")).body).toMatchObject({ status: "To submit to SMEG", closedOn: null });
    expect((await step(job.id, "claimed")).body).toMatchObject({ status: "Closed", closingReason: "Repaired", closedOn: DAY });
  });

  it("an out-of-warranty Job of a Partner goes from To check straight to Closed", async () => {
    const { h, newJob, step, see, book, report } = await setup();
    const { contact } = (await h.call("POST", "/api/contacts", { kind: "organisation", name: "Made-up Partner", phones: ["021 555 0100"], isPartner: true }, h.owner)).body;
    const job = await newJob({ leadChannel: "Partner", partnerId: contact.id });
    expect(await see(job.id)).toEqual(["To book"]); // no fee for a partner job
    await book(job.id);
    await report();

    expect((await step(job.id, "checked", { reason: "Can't be repaired" })).body).toMatchObject({ status: "Closed", closingReason: "Can't be repaired" });
  });

  it("workshop: the label comes and goes", async () => {
    const { newJob, step, see, book } = await setup();
    const job = await newJob({ feeBeforeVisit: false });
    await book(job.id);

    await step(job.id, "takenToWorkshop");
    expect(await see(job.id)).toEqual(["In progress", "In the workshop"]);
    await step(job.id, "quoteSent");
    expect(await see(job.id)).toEqual(["Waiting for approval", "In the workshop"]);
    await step(job.id, "approved"); // no parts to order, so the repair goes on
    expect(await see(job.id)).toEqual(["In progress", "In the workshop"]);
    await step(job.id, "workshopDone");
    expect(await see(job.id)).toEqual(["To book"]);
  });

  it("refuses a step that doesn't fit, or doesn't exist, and changes nothing", async () => {
    const { newJob, step, see } = await setup();
    const job = await newJob();
    const before = await see(job.id);

    expect((await step(job.id, "claimed")).body).toEqual({ error: "move_not_allowed" });
    expect((await step(job.id, "partsArrived")).body).toEqual({ error: "unknown_step" });
    expect((await step("missing", "feePaid")).status).toBe(404);
    expect(await see(job.id)).toEqual(before);
  });

  it("keeps a report that comes in after the Job was closed, and leaves it closed", async () => {
    const { newJob, move, see, book, report } = await setup();
    const job = await newJob({ feeBeforeVisit: false });
    await book(job.id);
    await move(job.id, "Closed", { reason: "Cancelled" });

    expect((await report()).status).toBe(200);
    expect(await see(job.id)).toEqual(["Closed"]);
  });
});

describe("moving a Job by hand", () => {
  it("lets the Office move it to any status, closing only with a reason and a date", async () => {
    const { newJob, move } = await setup();
    const job = await newJob();

    expect((await move(job.id, "To check")).body.status).toBe("To check");
    expect((await move(job.id, "Closed")).body).toEqual({ error: "reason_required" });
    expect((await move(job.id, "Closed", { reason: "Quote declined" })).body).toEqual({ error: "reason_required" });
    expect((await move(job.id, "Scheduled")).body).toEqual({ error: "move_not_allowed" });
    expect((await move(job.id, "Closed", { reason: "Client declined" })).body).toMatchObject({ status: "Closed", closingReason: "Client declined", closedOn: DAY });
  });

  it("opens a closed Job again, without its reason and date", async () => {
    const { newJob, move } = await setup();
    const job = await newJob();
    await move(job.id, "Closed", { reason: "Cancelled" });

    expect((await move(job.id, "To book")).body).toMatchObject({ status: "To book", closingReason: null, closedOn: null });
  });

  it("is refused to a Technician, steps too", async () => {
    const { h, newJob } = await setup();
    const job = await newJob();

    expect((await h.call("POST", `/api/jobs/${job.id}/transition`, { to: "To check" }, h.tech)).status).toBe(403);
    expect((await h.call("POST", `/api/jobs/${job.id}/step`, { step: "feePaid" }, h.tech)).status).toBe(403);
  });

  it("lets only one of two people win when they move the same Job at once", async () => {
    const { newJob, move, call } = await setup();
    const job = await newJob();

    const both = await Promise.all([move(job.id, "To check"), move(job.id, "Waiting for parts")]);

    const won = both.filter((r) => r.status === 200).map((r) => r.body.status);
    const entries = (await call("GET", `/api/jobs/${job.id}/timeline`)).body.filter((e: { from: string | null }) => e.from !== null);
    // Either the second saw the first's move and moved on from there, or it lost. Never both from To book.
    expect(entries.filter((e: { from: string }) => e.from === "To book")).toHaveLength(1);
    expect(entries).toHaveLength(won.length);
  });
});

describe("two things at once", () => {
  it("doesn't lose a visit report that comes in while the Office changes the Job", async () => {
    const { newJob, step, see, book, report } = await setup();
    const job = await newJob();
    await step(job.id, "feePaid");
    await book(job.id);

    const [paid, reported] = await Promise.all([step(job.id, "feeNotPaid"), report()]);

    expect([paid.status, reported.status]).toEqual([200, 200]);
    expect(await see(job.id)).toEqual(["To check"]);
  });
});

describe("the timeline", () => {
  it("records who moved the Job, when, from and to, and steps that only change a label", async () => {
    const { h, call, newJob, step, move } = await setup();
    const job = await newJob();
    h.deps.clock.advanceMinutes(5);
    await step(job.id, "feePaid");
    await step(job.id, "feePaid"); // again: nothing changes, nothing is written
    h.deps.clock.advanceMinutes(5);
    await move(job.id, "Closed", { reason: "Cancelled", note: "Bought a new oven" });

    const res = await call("GET", `/api/jobs/${job.id}/timeline`);

    const t0 = job.createdAt;
    expect(res.body).toEqual([
      { kind: "status", at: t0, by: "Owner", from: null, to: "To book", closingReason: null, note: null },
      { kind: "step", at: t0 + 5 * 60_000, by: "Owner", from: null, to: null, closingReason: null, note: "Fee marked as paid" },
      { kind: "status", at: t0 + 10 * 60_000, by: "Owner", from: "To book", to: "Closed", closingReason: "Cancelled", note: "Moved by hand. Bought a new oven" },
    ]);
  });
});

describe("the Job list", () => {
  it("lists Jobs newest first with their labels, filterable by status", async () => {
    const { call, newJob, move } = await setup();
    const a = await newJob();
    const b = await newJob({ warranty: true });
    const c = await newJob();
    await move(b.id, "In progress");
    await move(c.id, "Closed", { reason: "Cancelled" });

    const all = await call("GET", "/api/jobs");
    const inProgress = await call("GET", "/api/jobs?status=In%20progress");
    const open = await call("GET", "/api/jobs?open=true");
    const two = await call("GET", "/api/jobs?status=To%20book&status=In%20progress");

    expect(all.body.map((j: { number: number }) => j.number)).toEqual([1003, 1002, 1001]);
    expect(all.body[0]).toMatchObject({ id: c.id, number: 1003, status: "Closed", labels: [], customerName: "Nandi Example", applianceType: "Oven", warranty: false, serviceSuburb: "Milkwood" });
    expect(all.body[2]).toMatchObject({ status: "To book", labels: ["Waiting for fee"] });
    expect(inProgress.body.map((j: { id: string }) => j.id)).toEqual([b.id]);
    expect(open.body.map((j: { id: string }) => j.id)).toEqual([b.id, a.id]);
    expect(two.body.map((j: { id: string }) => j.id)).toEqual([b.id, a.id]);
  });

  it("is Office only", async () => {
    const { h } = await setup();

    expect((await h.call("GET", "/api/jobs", undefined, h.tech)).status).toBe(403);
  });
});
