import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const addTech = async (name: string) => {
    const user = (await call("POST", "/api/users", { name, email: `${name.toLowerCase()}@example.co.za`, role: "technician" })).body;
    return { user, cookie: await h.signIn(`${name.toLowerCase()}@example.co.za`) };
  };
  const contact = async (body: Record<string, unknown>) => (await call("POST", "/api/contacts", body)).body.contact;

  const customer = await contact({ kind: "person", name: "Nandi Example", phones: ["082 123 4567", "021 555 0199"], email: "nandi@example.co.za", addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] });
  const agent = await contact({ kind: "organisation", name: "Seaview Rentals", phones: ["021 555 0000"], email: "rentals@seaview.example.co.za" });

  const newJob = async () =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        payerId: agent.id,
        partnerId: "azoza",
        partnerReference: "SMEG-000052",
        payerReference: "WO-88-SECRET",
        warranty: true,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        appliance: { type: "Oven", brand: "SMEG", model: "sf6341gvx", serialNumber: "abc123", purchaseDate: "2025-03-01" },
        reportedFault: "Lower oven burner cutting out",
        faultCategory: "Ignition",
      })
    ).body;
  const book = (jobId: string, technicianId: string, date: string) =>
    call("POST", `/api/jobs/${jobId}/visits`, { technicianId, date }).then((r) => r.body);
  const report = (visit: { id: string }, cookie: string) => call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Looked at it" }, cookie);
  return { h, owner, call, addTech, newJob, book, report };
}

describe("a Technician's day", () => {
  it("lists only their own Visits for the day, in the order the Office set", async () => {
    const { call, addTech, newJob, book } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const [j1, j2, j3, j4] = [await newJob(), await newJob(), await newJob(), await newJob()];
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
      jobNumber: j2.number,
      customerName: "Nandi Example",
      suburb: "Milkwood",
      applianceType: "Oven",
      reportedFault: "Lower oven burner cutting out",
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
    const last = await book(older.id, techOne.user.id, "2026-12-03");
    await report(last, techOne.cookie);
    await book(older.id, techTwo.user.id, "2026-12-09");
    const only = await book(newer.id, techOne.user.id, "2026-12-04");
    await book(notTheirs.id, techTwo.user.id, "2026-12-04");

    const { status, body } = await call("GET", "/api/my/jobs", undefined, techOne.cookie);

    expect(status).toBe(200);
    expect(body.map((j: { number: number; lastVisit: unknown }) => [j.number, j.lastVisit])).toEqual([
      [newer.number, { id: only.id, date: "2026-12-04" }],
      [older.number, { id: last.id, date: "2026-12-03" }],
    ]);
    // What a job is and where, but not who pays, the partner, or any number of theirs.
    expect(body[0]).toEqual({ number: newer.number, status: "In progress", applianceType: "Oven", brand: "SMEG", suburb: "Milkwood", customerName: "Nandi Example", lastVisit: { id: only.id, date: "2026-12-04" } });
  });
});

describe("a Visit's detail", () => {
  it("shows everything needed on site: customer, address, appliance, fault and past Visits", async () => {
    const { call, addTech, newJob, book, report } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const job = await newJob();
    const first = await book(job.id, techTwo.user.id, "2026-12-01");
    await report(first, techTwo.cookie);
    const second = await book(job.id, techOne.user.id, "2026-12-08");

    const res = await call("GET", `/api/my/visits/${second.id}`, undefined, techOne.cookie);

    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      id: second.id,
      fromBigin: false,
      date: "2026-12-08",
      status: "Planned",
      jobNumber: job.number,
      customer: { name: "Nandi Example", phones: ["+27821234567", "+27215550199"] },
      address: { line: "14 Kettle Lane", suburb: "Milkwood" },
      appliance: { type: "Oven", brand: "SMEG", model: "SF6341GVX", serialNumber: "ABC123", purchaseDate: "2025-03-01" },
      reportedFault: "Lower oven burner cutting out",
      faultCategory: "Ignition",
      travel: { roundTripKm: null, source: null },
      pastVisits: [
        { id: first.id, date: "2026-12-01", status: "Done", technicianName: "TechTwo", workNotes: "Looked at it", partsUsed: [], partsNeeded: [], photos: [] },
      ],
    });
  });

  it("never includes the Payer, Partner, references, prices or the Customer's email", async () => {
    const { call, addTech, newJob, book } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob();
    const visit = await book(job.id, techOne.user.id, "2026-12-03");

    const detail = JSON.stringify((await call("GET", `/api/my/visits/${visit.id}`, undefined, techOne.cookie)).body);
    const day = JSON.stringify((await call("GET", "/api/my/visits?date=2026-12-03", undefined, techOne.cookie)).body);

    for (const raw of [detail, day]) {
      for (const secret of ["Seaview", "Azoza", "azoza", "SMEG-000052", "WO-88-SECRET", "rentals@pg", "nandi@example"]) {
        expect(raw).not.toContain(secret);
      }
      for (const key of ["payer", "partner", "reference", "price", "warranty", "leadChannel", "email", "estimate", "invoice"]) {
        expect(raw.toLowerCase()).not.toContain(`"${key}`);
      }
    }
  });

  it("returns not found for a Visit assigned to another Technician", async () => {
    const { call, addTech, newJob, book } = await setup();
    const techOne = await addTech("TechOne");
    const techTwo = await addTech("TechTwo");
    const job = await newJob();
    const theirs = await book(job.id, techTwo.user.id, "2026-12-03");

    expect((await call("GET", `/api/my/visits/${theirs.id}`, undefined, techOne.cookie)).status).toBe(404);
    expect((await call("GET", "/api/my/visits/missing", undefined, techOne.cookie)).status).toBe(404);
  });

  it("keeps Technicians out of the Office's Job, Contact and board endpoints", async () => {
    const { call, addTech, newJob } = await setup();
    const techOne = await addTech("TechOne");
    const job = await newJob();

    for (const path of [`/api/jobs/${job.id}`, `/api/jobs/${job.id}/visits`, `/api/jobs/${job.id}/timeline`, "/api/schedule?from=2026-12-01&to=2026-12-07", "/api/contacts?q=nandi", "/api/technicians"]) {
      expect((await call("GET", path, undefined, techOne.cookie)).status, path).toBe(403);
    }
  });
});

describe("access", () => {
  it("holds only a person's own Visits for the Office too", async () => {
    const { call, addTech, newJob, book, owner } = await setup();
    const techOne = await addTech("TechOne");
    const visit = await book((await newJob()).id, techOne.user.id, "2026-12-03");

    expect((await call("GET", "/api/my/visits?date=2026-12-03", undefined, owner)).body).toEqual([]);
    expect((await call("GET", `/api/my/visits/${visit.id}`, undefined, owner)).status).toBe(404);
  });
});
