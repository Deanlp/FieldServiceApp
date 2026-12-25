import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

const here = { lat: -34.5000, lng: 18.5000, accuracyMeters: 12 };

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const techOneUser = (await call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
  const techOne = { user: techOneUser, cookie: await h.signIn("techone@example.co.za") };
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = async (warranty = false) =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        warranty,
        feeBeforeVisit: false,
        appliance: { type: "Oven" },
        reportedFault: "Not heating",
      })
    ).body;
  const order = (jobId: string, body: Record<string, unknown> = {}) =>
    call("POST", `/api/jobs/${jobId}/parts-orders`, {
      supplier: "SMEG SA",
      supplierRef: "PO-5521",
      orderDate: "2026-11-02",
      expectedDate: "2026-11-06",
      parts: [{ partNumber: "810930075", description: "Ignitor", quantity: 2 }],
      ...body,
    });
  /** A Visit that finished with parts still needed. */
  const finishedWithNeeds = async (jobId: string, needed: { partNumber: string; description: string; quantity: number }[]) => {
    const visit = (await call("POST", `/api/jobs/${jobId}/visits`, { technicianId: techOneUser.id, date: "2026-11-02", startTime: "08:00" })).body.visit;
    await call("POST", `/api/my/visits/${visit.id}/status`, { to: "On my way", location: here }, techOne.cookie);
    await call("POST", `/api/my/visits/${visit.id}/status`, { to: "On site", location: here }, techOne.cookie);
    await call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Assessed", partsUsed: [], partsNeeded: needed, location: here }, techOne.cookie);
    return visit;
  };
  return { h, owner, call, techOne, newJob, order, finishedWithNeeds };
}

describe("ordering parts for a Job", () => {
  it("records the supplier, dates, supplier reference and each part ordered", async () => {
    const { call, newJob, order } = await setup();
    const job = await newJob();

    const res = await order(job.id, {
      parts: [
        { partNumber: "810930075", description: "Ignitor", quantity: 2 },
        { partNumber: "818650277", description: "Thermocouple", quantity: 1 },
      ],
    });

    expect(res.status).toBe(201);
    expect(res.body.orders).toEqual([
      { id: expect.any(String), jobId: job.id, supplier: "SMEG SA", supplierRef: "PO-5521", partNumber: "810930075", description: "Ignitor", quantity: 2, orderDate: "2026-11-02", expectedDate: "2026-11-06", arrivedAt: null },
      { id: expect.any(String), jobId: job.id, supplier: "SMEG SA", supplierRef: "PO-5521", partNumber: "818650277", description: "Thermocouple", quantity: 1, orderDate: "2026-11-02", expectedDate: "2026-11-06", arrivedAt: null },
    ]);
    const listed = (await call("GET", `/api/jobs/${job.id}/parts-orders`)).body;
    expect(listed.orders.map((o: { partNumber: string }) => o.partNumber)).toEqual(["810930075", "818650277"]);
    expect(listed.partsIn).toBe(false);
  });

  it("defaults the order date to today in Cape Town and allows an unknown arrival date", async () => {
    const { newJob, order } = await setup();
    const job = await newJob();

    const res = await order(job.id, { orderDate: undefined, expectedDate: undefined, supplierRef: undefined });

    expect(res.body.orders[0]).toMatchObject({ orderDate: "2026-11-02", expectedDate: null, supplierRef: null });
  });

  it("offers the Technician's parts-needed list, and ordering from it clears the Parts needed marker", async () => {
    const { call, newJob, order, finishedWithNeeds } = await setup();
    const job = await newJob();
    await finishedWithNeeds(job.id, [
      { partNumber: "DG-22", description: "Oven door glass", quantity: 1 },
      { partNumber: "SL-9", description: "Door seal", quantity: 1 },
    ]);
    const before = (await call("GET", `/api/jobs/${job.id}/parts-orders`)).body;
    expect(before.needed.map((n: { partNumber: string }) => n.partNumber)).toEqual(["DG-22", "SL-9"]);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.partsNeeded).toBe(true);

    await order(job.id, { parts: [{ partNumber: "DG-22-B", description: "Oven door glass (alt)", quantity: 1, visitPartId: before.needed[0].id }] });

    const after = (await call("GET", `/api/jobs/${job.id}/parts-orders`)).body;
    expect(after.needed.map((n: { partNumber: string }) => n.partNumber)).toEqual(["SL-9"]);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.partsNeeded).toBe(true);

    await order(job.id, { parts: [{ partNumber: "SL-9", description: "Door seal", quantity: 1, visitPartId: after.needed[0].id }] });
    expect((await call("GET", `/api/jobs/${job.id}`)).body.partsNeeded).toBe(false);
    expect((await call("GET", "/api/jobs")).body.jobs[0].next).toBe("The parts are due Friday 6 November");
  });

  it("moves the Job to Waiting for parts", async () => {
    const { call, newJob, order } = await setup();
    const job = await newJob();

    await order(job.id);

    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("Waiting for parts");
    const timeline = (await call("GET", `/api/jobs/${job.id}/timeline`)).body;
    expect(timeline.at(-1)).toMatchObject({ kind: "status", from: "To book", to: "Waiting for parts", note: "Parts ordered" });
    expect(timeline.some((e: { note: string | null }) => e.note === "Parts ordered from SMEG SA: 2 × 810930075 Ignitor (expected Fri 6 Nov)")).toBe(true);
  });

  it("doesn't call off a Visit that is still planned", async () => {
    const { call, newJob, order, techOne } = await setup();
    const job = await newJob();
    await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: techOne.user.id, date: "2026-11-09", startTime: "08:00" });

    const res = await order(job.id);

    expect(res.status).toBe(201);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("In progress");
  });

  it.each([
    ["no supplier", { supplier: " " }, "supplier_required"],
    ["no parts", { parts: [] }, "invalid_part"],
    ["a part with no number", { parts: [{ partNumber: "", description: "Ignitor", quantity: 1 }] }, "invalid_part"],
    ["a zero quantity", { parts: [{ partNumber: "1", description: "Ignitor", quantity: 0 }] }, "invalid_part"],
    ["a bad order date", { orderDate: "2026-02-30" }, "invalid_date"],
    ["an expected date before the order date", { expectedDate: "2026-10-01" }, "invalid_expected_date"],
    ["a part from a different Job's needed list", { parts: [{ partNumber: "1", description: "Seal", quantity: 1, visitPartId: "someone-elses" }] }, "unknown_needed_part"],
  ])("refuses an order with %s", async (_n, overrides, error) => {
    const { newJob, order } = await setup();
    const job = await newJob();

    const res = await order(job.id, overrides);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("refuses orders on a closed Job", async () => {
    const { call, newJob, order } = await setup();
    const job = await newJob();
    await call("POST", `/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Cancelled" });

    expect((await order(job.id)).body.error).toBe("job_not_open");
  });
});

describe("parts arriving", () => {
  it("marks lines arrived one by one, and moves the Job to To book with the last one", async () => {
    const { h, call, newJob, order } = await setup();
    const job = await newJob();
    const orders = (await order(job.id, { parts: [
      { partNumber: "A", description: "Ignitor", quantity: 1 },
      { partNumber: "B", description: "Thermocouple", quantity: 1 },
    ] })).body.orders;
    h.deps.clock.advanceMinutes(60);

    const first = await call("PATCH", `/api/parts-orders/${orders[0].id}`, { arrived: true });
    expect(first.body.order.arrivedAt).toBe(Date.parse("2026-11-02T09:00:00Z"));
    expect(first.body.partsIn).toBe(false);
    expect((await call("GET", `/api/jobs/${job.id}`)).body).toMatchObject({ status: "Waiting for parts", partsIn: false });

    const second = await call("PATCH", `/api/parts-orders/${orders[1].id}`, { arrived: true });
    expect(second.body.partsIn).toBe(true);
    expect((await call("GET", `/api/jobs/${job.id}`)).body).toMatchObject({ status: "To book", partsIn: true });
    const timeline = (await call("GET", `/api/jobs/${job.id}/timeline`)).body;
    expect(timeline.slice(-2)).toMatchObject([
      { kind: "parts", note: "Parts arrived: 1 × B Thermocouple." },
      { kind: "status", from: "Waiting for parts", to: "To book", note: "All parts are in" },
    ]);

    await call("PATCH", `/api/parts-orders/${orders[1].id}`, { arrived: false });
    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("Waiting for parts");
    await call("DELETE", `/api/parts-orders/${orders[1].id}`);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("To book");
  });

  it("keeps the Job waiting while a needed part isn't ordered yet", async () => {
    const { call, newJob, order, finishedWithNeeds } = await setup();
    const job = await newJob();
    await finishedWithNeeds(job.id, [{ partNumber: "A", description: "Ignitor", quantity: 1 }, { partNumber: "B", description: "Seal", quantity: 1 }]);
    const { needed } = (await call("GET", `/api/jobs/${job.id}/parts-orders`)).body;
    const [line] = (await order(job.id, { parts: [{ partNumber: "A", description: "Ignitor", quantity: 1, visitPartId: needed[0].id }] })).body.orders;

    await call("PATCH", `/api/parts-orders/${line.id}`, { arrived: true });

    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("Waiting for parts");
  });

  it("can take an arrival back, and move an expected date when the supplier slips", async () => {
    const { call, newJob, order } = await setup();
    const job = await newJob();
    const [line] = (await order(job.id)).body.orders;
    await call("PATCH", `/api/parts-orders/${line.id}`, { arrived: true });

    const undone = await call("PATCH", `/api/parts-orders/${line.id}`, { arrived: false, expectedDate: "2026-11-13" });

    expect(undone.body.order).toMatchObject({ arrivedAt: null, expectedDate: "2026-11-13" });
    expect(undone.body.partsIn).toBe(false);
    expect((await call("PATCH", `/api/parts-orders/${line.id}`, { expectedDate: "2026-10-01" })).body.error).toBe("invalid_expected_date");
    expect((await call("PATCH", "/api/parts-orders/missing", { arrived: true })).status).toBe(404);
  });

  it("deleting a line removes it, and puts a linked needed part back on the list", async () => {
    const { call, newJob, order, finishedWithNeeds } = await setup();
    const job = await newJob();
    await finishedWithNeeds(job.id, [{ partNumber: "DG-22", description: "Oven door glass", quantity: 1 }]);
    const needed = (await call("GET", `/api/jobs/${job.id}/parts-orders`)).body.needed[0];
    const [line] = (await order(job.id, { parts: [{ partNumber: "DG-22", description: "Oven door glass", quantity: 1, visitPartId: needed.id }] })).body.orders;
    expect((await call("GET", `/api/jobs/${job.id}`)).body.partsNeeded).toBe(false);

    expect((await call("DELETE", `/api/parts-orders/${line.id}`)).status).toBe(200);

    const after = (await call("GET", `/api/jobs/${job.id}/parts-orders`)).body;
    expect(after.orders).toEqual([]);
    expect(after.needed.map((n: { partNumber: string }) => n.partNumber)).toEqual(["DG-22"]);
    expect((await call("GET", `/api/jobs/${job.id}`)).body.partsNeeded).toBe(true);
  });
});

describe("the list of Jobs waiting for parts", () => {
  it("lists Jobs waiting on parts with what is outstanding, earliest first, overdue flagged", async () => {
    const { h, call, newJob, order, techOne } = await setup();
    const late = await newJob();
    const soon = await newJob();
    const noDate = await newJob();
    const notWaiting = await newJob();
    await order(late.id, { supplier: "Spares Co", expectedDate: "2026-11-02", parts: [{ partNumber: "L1", description: "Pump", quantity: 1 }] });
    await order(soon.id, { expectedDate: "2026-11-10" });
    await order(noDate.id, { expectedDate: undefined });
    await order(notWaiting.id); // ordered, but its Visit is already booked
    await call("POST", `/api/jobs/${notWaiting.id}/visits`, { technicianId: techOne.user.id, date: "2026-11-09", startTime: "08:00" });
    h.deps.clock.advanceMinutes(24 * 60); // 3 Nov: the 2 Nov arrival is now overdue

    const res = await call("GET", "/api/parts/awaiting");

    expect(res.status).toBe(200);
    expect(res.body.map((j: { jobNumber: number }) => j.jobNumber)).toEqual([late.number, soon.number, noDate.number]);
    expect(res.body[0]).toEqual({
      jobId: late.id,
      fromBigin: false,
      jobNumber: late.number,
      customerName: "Nandi Example",
      suburb: "Milkwood",
      applianceType: "Oven",
      ordered: true,
      partsIn: false,
      arrivedCount: 0,
      earliestExpected: "2026-11-02",
      overdue: true,
      outstanding: [{ id: expect.any(String), supplier: "Spares Co", partNumber: "L1", description: "Pump", quantity: 1, expectedDate: "2026-11-02", overdue: true }],
      needed: [],
    });
    expect(res.body[1]).toMatchObject({ overdue: false, earliestExpected: "2026-11-10" });
    expect(res.body[2]).toMatchObject({ overdue: false, earliestExpected: null });
  });

  it("shows a Job that has nothing ordered yet, with the parts the Technician said it needs", async () => {
    const { call, newJob, finishedWithNeeds } = await setup();
    const job = await newJob();
    await finishedWithNeeds(job.id, [{ partNumber: "DG-22", description: "Oven door glass", quantity: 1 }]);
    await call("POST", `/api/jobs/${job.id}/transition`, { to: "Waiting for parts" });

    const [row] = (await call("GET", "/api/parts/awaiting")).body;

    expect(row).toMatchObject({ jobId: job.id, ordered: false, partsIn: false, outstanding: [], needed: [{ partNumber: "DG-22", description: "Oven door glass", quantity: 1 }] });
  });

  it("drops a Job once its parts are all in", async () => {
    const { call, newJob, order } = await setup();
    const job = await newJob();
    const [line] = (await order(job.id)).body.orders;
    expect((await call("GET", "/api/parts/awaiting")).body).toHaveLength(1);

    await call("PATCH", `/api/parts-orders/${line.id}`, { arrived: true });

    expect((await call("GET", "/api/parts/awaiting")).body).toEqual([]);
  });
});

describe("access", () => {
  it("is for the Office only", async () => {
    const { call, newJob, order, techOne } = await setup();
    const job = await newJob();
    const [line] = (await order(job.id)).body.orders;

    for (const [method, path, body] of [
      ["GET", `/api/jobs/${job.id}/parts-orders`, undefined],
      ["POST", `/api/jobs/${job.id}/parts-orders`, { supplier: "X", parts: [{ partNumber: "1", description: "d", quantity: 1 }] }],
      ["PATCH", `/api/parts-orders/${line.id}`, { arrived: true }],
      ["DELETE", `/api/parts-orders/${line.id}`, undefined],
      ["GET", "/api/parts/awaiting", undefined],
    ] as const) {
      expect((await call(method, path, body, techOne.cookie)).status, `${method} ${path}`).toBe(403);
    }
  });
});
