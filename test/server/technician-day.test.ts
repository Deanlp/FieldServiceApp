import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Features } from "../../src/domain/features";
import { harness } from "../support/auth";

async function setup(features: Partial<Features> = {}) {
  const h = harness(features);
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const addTech = async (name: string) => {
    const user = (await call("POST", "/api/users", { name, email: `${name.toLowerCase()}@example.co.za`, role: "technician" })).body;
    return { user, cookie: await h.signIn(`${name.toLowerCase()}@example.co.za`) };
  };
  const contact = async (body: Record<string, unknown>) => (await call("POST", "/api/contacts", body)).body.contact;

  const customer = await contact({ kind: "person", name: "Nandi Example", phones: ["082 123 4567", "021 555 0199"], email: "nandi@example.co.za", addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] });
  const agent = await contact({ kind: "organisation", name: "Seaview Rentals", phones: ["021 555 0000"], email: "rentals@seaview.example.co.za" });

  const newJob = async (more: object = {}) =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        payerId: agent.id,
        partnerId: "azoza",
        partnerReference: "SMEG-000052",
        payerReference: "WO-88-SECRET",
        feeBeforeVisit: false,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        appliance: { type: "Oven", brand: "SMEG", model: "sf6341gvx", serialNumber: "abc123", purchaseDate: "2025-03-01" },
        reportedFault: "Lower oven burner cutting out",
        faultCategory: "Ignition",
        ...more,
      })
    ).body;
  const book = (jobId: string, technicianId: string, date: string) =>
    call("POST", `/api/jobs/${jobId}/visits`, { technicianId, date }).then((r) => r.body);
  const report = (visit: { id: string }, cookie: string, more: object = {}) => call("POST", `/api/my/visits/${visit.id}/close-out`, { result: "partsNeeded" in more ? "Parts needed" : "Finished", workNotes: "Looked at it", ...more }, cookie);
  return { h, owner, call, addTech, newJob, book, report };
}

const closed = { to: "Closed", reason: "Repaired" };
const order = (partNumber: string, description: string) => ({ partNumber, description, quantity: 1 });

describe("a Technician's day", () => {
  it("lists only their own stops, in the order the Office set, with all they need to get there", async () => {
    const { call, addTech, newJob, book } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const [j1, j2, j3, j4] = [await newJob(), await newJob({ gateCode: "#4321" }), await newJob(), await newJob()];
    const later = await book(j1.id, techOne.user.id, "2026-12-03");
    const earlier = await book(j2.id, techOne.user.id, "2026-12-03");
    await book(j3.id, techTwo.user.id, "2026-12-03");
    await book(j4.id, techOne.user.id, "2026-12-04");
    await call("POST", `/api/visits/${earlier.id}/move`, { to: "earlier" });

    const res = await call("GET", "/api/my/visits?date=2026-12-03", undefined, techOne.cookie);

    expect(res.status).toBe(200);
    expect(res.body.map((v: { id: string }) => v.id)).toEqual([earlier.id, later.id]);
    expect(res.body[0]).toEqual({
      id: earlier.id,
      date: "2026-12-03",
      status: "Planned",
      fromBigin: false,
      isReturn: false,
      jobNumber: j2.number,
      customer: { name: "Nandi Example", phones: ["+27821234567", "+27215550199"] },
      partner: "Azoza",
      address: { line: "14 Kettle Lane", suburb: "Milkwood" },
      gateCode: "#4321",
      appliance: { type: "Oven", brand: "SMEG" },
      reportedFault: "Lower oven burner cutting out",
      takeAlong: [],
    });
  });

  it("defaults to today in Cape Town", async () => {
    const { h, call, addTech, newJob, book } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob();
    // The test clock starts at 2026-11-02 08:00 UTC, which is 10:00 in Cape Town.
    await book(job.id, techOne.user.id, "2026-11-02");
    h.deps.clock.advanceMinutes(15 * 60); // 01:00 on 3 Nov in Cape Town, but still 2 Nov in UTC

    expect((await call("GET", "/api/my/visits", undefined, techOne.cookie)).body).toEqual([]);
  });

  it("says first or return visit, and which parts to take along until they are fitted", async () => {
    const { call, addTech, newJob, book, report } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob();
    const day = async (date: string) => (await call("GET", `/api/my/visits?date=${date}`, undefined, techOne.cookie)).body[0];
    const history = async () => (await call("GET", `/api/my/jobs/${job.id}`, undefined, techOne.cookie)).body.parts.map((p: any) => [p.description, p.state, p.expectedDate]);
    await report(await book(job.id, techOne.user.id, "2026-11-02"), techOne.cookie, { partsNeeded: [order("000111", "Element"), order("000222", "Hinge"), order("000333", "Seal")] });
    const { needed } = (await call("GET", `/api/jobs/${job.id}/parts-orders`)).body;
    const { orders } = (await call("POST", `/api/jobs/${job.id}/parts-orders`, { supplier: "Secret Supplies", supplierRef: "PO-SECRET", expectedDate: "2026-11-09", parts: needed.slice(0, 2).map((n: any) => ({ ...n, visitPartId: n.id })) })).body;
    await call("PATCH", `/api/parts-orders/${orders[0].id}`, { arrived: true });
    const second = await book(job.id, techOne.user.id, "2026-11-10");

    expect(await day("2026-11-02")).toMatchObject({ status: "Done", isReturn: false, takeAlong: [] });
    expect(await day("2026-11-10")).toMatchObject({ status: "Planned", isReturn: true, takeAlong: [order("000111", "Element")] });
    expect(await history()).toEqual([["Element", "Here", null], ["Hinge", "Ordered", "2026-11-09"], ["Seal", "To order", null]]);

    await report(second, techOne.cookie, { partsUsed: [order("000111", "Element")] });
    await book(job.id, techOne.user.id, "2026-11-20");
    expect((await day("2026-11-20")).takeAlong).toEqual([]);
    expect((await history())[0]).toEqual(["Element", "Fitted", null]);
  });
});

describe("a Technician's jobs", () => {
  it("lists each job they have a visit on once, at their own last visit, and nobody else's", async () => {
    const { call, addTech, newJob, book, report } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const older = await newJob();
    const newer = await newJob();
    const notTheirs = await newJob();
    await report(await book(older.id, techOne.user.id, "2026-12-01"), techOne.cookie);
    await report(await book(older.id, techOne.user.id, "2026-12-03"), techOne.cookie);
    await book(older.id, techTwo.user.id, "2026-12-09");
    await book(newer.id, techOne.user.id, "2026-12-04");
    await book(notTheirs.id, techTwo.user.id, "2026-12-04");

    const { status, body } = await call("GET", "/api/my/jobs", undefined, techOne.cookie);

    expect(status).toBe(200);
    expect(body.map((j: { number: number; lastVisit: string }) => [j.number, j.lastVisit])).toEqual([[newer.number, "2026-12-04"], [older.number, "2026-12-03"]]);
    expect(body[0]).toEqual({ number: newer.number, status: "In progress", appliance: { type: "Oven", brand: "SMEG" }, suburb: "Milkwood", customerName: "Nandi Example", partner: "Azoza", assigned: false, hasTodo: false, lastVisit: "2026-12-04" });
  });

  it("opens one with everything that happened on it, by its number too", async () => {
    const { h, call, addTech, newJob, book, report } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const job = await newJob({ gateCode: "#4321" });
    const first = await book(job.id, techTwo.user.id, "2026-11-02");
    const photo = crypto.randomUUID();
    await h.callRaw("PUT", `/api/my/jobs/${job.id}/photos/${photo}?kind=plate&visit=${first.id}`, new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]), { "content-type": "image/jpeg" }, techTwo.cookie);
    await report(first, techTwo.cookie, { partsUsed: [order("000444", "Fuse")] });
    const second = await book(job.id, techOne.user.id, "2026-12-08");

    const res = await call("GET", `/api/my/jobs/AR${job.number}`, undefined, techOne.cookie);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: job.id,
      number: job.number,
      status: "In progress",
      fromBigin: false,
      customer: { name: "Nandi Example", phones: ["+27821234567", "+27215550199"] },
      billing: { name: "Seaview Rentals", phones: ["+27215550000"] },
      partner: "Azoza",
      address: { line: "14 Kettle Lane", suburb: "Milkwood" },
      gateCode: "#4321",
      appliance: { type: "Oven", brand: "SMEG", model: "SF6341GVX", serialNumber: "ABC123", purchaseDate: "2025-03-01" },
      reportedFault: "Lower oven burner cutting out",
      faultCategory: "Ignition",
      parts: [],
      showsReleaseForm: true,
      photos: [{ id: photo, kind: "plate", by: "TechTwo", at: expect.any(Number), canRemove: false }],
      visits: [
        { id: second.id, date: "2026-12-08", status: "Planned", technicianName: "TechOne", mine: true, result: null, workNotes: null, partsUsed: [], partsNeeded: [] },
        { id: first.id, date: "2026-11-02", status: "Done", technicianName: "TechTwo", mine: false, result: "Finished", workNotes: "Looked at it", partsUsed: [order("000444", "Fuse")], partsNeeded: [] },
      ],
    });
    expect((await call("GET", `/api/my/jobs/${job.id}`, undefined, techOne.cookie)).body).toEqual(res.body);
    expect((await h.callRaw("GET", `/api/photos/${photo}`, undefined, {}, techOne.cookie)).status).toBe(200);
  });

  it("has no billing contact of its own when that is the person at the address", async () => {
    const { call, addTech, newJob, book } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob({ payerId: undefined, partnerId: undefined, partnerReference: undefined, warranty: false, feeBeforeVisit: false });
    await book(job.id, techOne.user.id, "2026-12-08");
    expect((await call("GET", `/api/my/jobs/${job.id}`, undefined, techOne.cookie)).body).toMatchObject({ billing: null, partner: null });
  });

  it("answers 404 for a job that isn't theirs, by its number or its id, also to the Office, and once their visit is taken off", async () => {
    const { h, call, addTech, newJob, book, owner } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const job = await newJob();
    const visit = await book(job.id, techTwo.user.id, "2026-12-03");
    const open = async (cookie: string, ref: string) => h.call("GET", `/api/my/jobs/${ref}`, undefined, cookie);

    for (const ref of [`AR${job.number}`, `ar${job.number}`, job.id, "AR999999", "missing"]) {
      for (const cookie of [techOne.cookie, owner]) expect([ref, (await open(cookie, ref)).status, (await open(cookie, ref)).body]).toEqual([ref, 404, { error: "not_found" }]);
    }
    expect((await open(techTwo.cookie, job.id)).status).toBe(200);
    await call("DELETE", `/api/visits/${visit.id}`);
    expect((await open(techTwo.cookie, job.id)).status).toBe(404);
  });
});

describe("the gate code", () => {
  it("is there only while the Job is open", async () => {
    const { call, addTech, newJob, book } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob({ gateCode: "#4321" });
    await book(job.id, techOne.user.id, "2026-11-02");
    const codes = async () => [
      (await call("GET", `/api/my/jobs/${job.id}`, undefined, techOne.cookie)).body.gateCode,
      (await call("GET", "/api/my/visits?date=2026-11-02", undefined, techOne.cookie)).body[0].gateCode,
    ];
    expect(await codes()).toEqual(["#4321", "#4321"]);

    await call("POST", `/api/jobs/${job.id}/transition`, closed);
    expect(await codes()).toEqual([null, null]);
    // Closing wipes it. Even one that was left behind doesn't go out.
    await env.DB.prepare("UPDATE job SET gate_code = '#4321' WHERE id = ?").bind(job.id).run();
    expect(await codes()).toEqual([null, null]);
  });

  it("is off a stop that is done, and never in the list of jobs, the report or a message", async () => {
    const { call, addTech, newJob, book, report } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob({ gateCode: "#4321" });
    const visit = await book(job.id, techOne.user.id, "2026-11-02");
    for (const path of ["/api/my/jobs", `/api/my/visits/${visit.id}`, `/api/my/visits/${visit.id}/messages/new`]) {
      expect(withoutIds(JSON.stringify((await call("GET", path, undefined, techOne.cookie)).body))).not.toContain("4321");
    }
    await report(visit, techOne.cookie);
    expect((await call("GET", "/api/my/visits?date=2026-11-02", undefined, techOne.cookie)).body[0].gateCode).toBeNull();
  });
});

/** Record ids are random, so any short number can be in one by chance (#83). */
function withoutIds(raw: string): string {
  return raw.replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "id");
}

describe("what never goes to a Technician's phone", () => {
  it("prices, the fee, email addresses, suppliers, and partner, quote, invoice and order numbers", async () => {
    const { h, call, addTech, newJob, book, report } = await setup({ itemSearch: true });
    h.deps.zoho.items = [{ itemId: "i1", sku: "000111", name: "Element", description: null, rate: 987.65, unit: "pcs" }];
    await call("POST", "/api/items/refresh");
    await call("PATCH", "/api/settings", { fee: "765" });
    const techOne = await addTech("TechOne");
    const job = await newJob();
    const visit = await book(job.id, techOne.user.id, "2026-11-02");
    await report(visit, techOne.cookie, { partsUsed: [{ ...order("000111", "Element"), itemId: "i1" }], partsNeeded: [order("000222", "Hinge")] });
    await call("POST", `/api/jobs/${job.id}/parts-orders`, { supplier: "Secret Supplies", supplierRef: "PO-SECRET", parts: [order("000222", "Hinge")] });
    await book(job.id, techOne.user.id, "2026-11-10");
    // The Office does get the price, so it is there to leak.
    expect(JSON.stringify((await call("GET", `/api/jobs/${job.id}/visits`)).body)).toContain("987.65");

    const paths = ["/api/my/jobs", `/api/my/jobs/${job.id}`, "/api/my/visits?date=2026-11-02", "/api/my/visits?date=2026-11-10", `/api/my/visits/${visit.id}`];
    for (const path of paths) {
      const { status, body } = await call("GET", path, undefined, techOne.cookie);
      expect([path, status]).toEqual([path, 200]);
      const raw = JSON.stringify(body);
      for (const secret of ["SMEG-000052", "WO-88-SECRET", "PO-SECRET", "Secret Supplies", "987", "765", "example.co.za"]) expect([path, secret, withoutIds(raw).includes(secret)]).toEqual([path, secret, false]);
      for (const id of [job.customer.id, job.payer.id]) expect([path, id, raw.includes(id)]).toEqual([path, id, false]);
      for (const key of ["payer", "reference", "price", "rate", "fee", "warranty", "email", "estimate", "invoice", "supplier", "item"]) expect([path, key, raw.toLowerCase().includes(`"${key}`)]).toEqual([path, key, false]);
    }
  });

  it("keeps Technicians out of the Office's Job, Contact and planner endpoints", async () => {
    const { call, addTech, newJob } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob();
    for (const path of [`/api/jobs/${job.id}`, `/api/jobs/${job.id}/visits`, `/api/jobs/${job.id}/timeline`, `/api/jobs/${job.id}/parts-orders`, "/api/schedule?from=2026-12-01&to=2026-12-07", "/api/contacts?q=nandi", "/api/technicians"]) {
      expect((await call("GET", path, undefined, techOne.cookie)).status, path).toBe(403);
    }
  });
});

describe("the report of a Visit", () => {
  it("starts with what the form needs, only for whoever the Visit is assigned to", async () => {
    const { call, addTech, newJob, book, owner } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const job = await newJob();
    const visit = await book(job.id, techOne.user.id, "2026-12-03");
    const open = (id: string, cookie: string) => call("GET", `/api/my/visits/${id}`, undefined, cookie);

    expect((await open(visit.id, techOne.cookie)).body).toEqual({
      id: visit.id, jobId: job.id, jobNumber: job.number, date: "2026-12-03", status: "Planned", fromBigin: false, technicianName: "TechOne", customerName: "Nandi Example",
      appliance: { type: "Oven", brand: "SMEG", model: "SF6341GVX", serialNumber: "ABC123" }, result: null, workNotes: null, partsNeeded: [], arrived: [], photos: [], showsReleaseForm: true,
    });
    for (const cookie of [techTwo.cookie, owner]) expect((await open(visit.id, cookie)).status).toBe(404);
    expect((await open("missing", techOne.cookie)).status).toBe(404);
    expect((await call("GET", "/api/my/visits?date=2026-12-03", undefined, owner)).body).toEqual([]);
  });
});
