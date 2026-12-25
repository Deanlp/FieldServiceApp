import { describe, expect, it } from "vitest";
import { EVERY_15_MINUTES } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

const here = { lat: -34.5000, lng: 18.5000, accuracyMeters: 12 };
const BASE = "5 Beacon Hill, Lantern Bay, Cape Town";
const OAK_ROAD = "14 Kettle Lane, Milkwood, South Africa";

async function setup({ base = BASE as string | null } = {}) {
  const h = harness({ travelKm: true, warranty: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const tech = (await call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
  const techCookie = await h.signIn("techone@example.co.za");
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  if (base) await call("PUT", "/api/settings/base-address", { baseAddress: base });

  const newJob = async (overrides: Record<string, unknown> = {}) =>
    (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        warranty: true,
        partnerId: "smeg",
        partnerReference: "000052",
        appliance: { type: "Oven", brand: "SMEG", serialNumber: "ABC123", purchaseDate: "2025-06-01" },
        reportedFault: "Not heating",
        ...overrides,
      })
    ).body;
  const book = async (jobId: string, date = "2026-11-03") =>
    (await call("POST", `/api/jobs/${jobId}/visits`, { technicianId: tech.id, date, startTime: "08:00" })).body.visit;
  const visits = async (jobId: string) => (await call("GET", `/api/jobs/${jobId}/visits`)).body as any[];
  const travelOf = async (jobId: string, i = 0) => (await visits(jobId))[i].travel;
  const job = async (jobId: string) => (await call("GET", `/api/jobs/${jobId}`)).body;
  const reachSite = async (visitId: string) => {
    for (const to of ["On my way", "On site"]) await call("POST", `/api/my/visits/${visitId}/status`, { to, location: here }, techCookie);
  };
  return { h, call, tech, techCookie, newJob, book, visits, travelOf, job, reachSite };
}

describe("base address (Settings)", () => {
  it("is set by the Office and starts unset", async () => {
    const { call } = await setup({ base: null });
    expect((await call("GET", "/api/settings/base-address")).body).toEqual({ baseAddress: null, travel: { visitsMissingKm: 0, lastError: null } });

    const res = await call("PUT", "/api/settings/base-address", { baseAddress: "  5 Beacon Hill,   Lantern Bay  " });
    expect(res.status).toBe(200);
    expect(res.body.baseAddress).toBe("5 Beacon Hill, Lantern Bay");
    expect((await call("PUT", "/api/settings/base-address", { baseAddress: " " })).body).toEqual({ error: "base_address_required" });
  });

  it("is Office only", async () => {
    const { call, techCookie } = await setup();
    expect((await call("GET", "/api/settings/base-address", undefined, techCookie)).status).toBe(403);
    expect((await call("PUT", "/api/settings/base-address", { baseAddress: "Elsewhere" }, techCookie)).status).toBe(403);
  });
});

describe("travel km when a Visit is booked", () => {
  it("is worked out from the base to the service address and back, as two legs, and stored on the Visit", async () => {
    const { h, newJob, book, travelOf } = await setup();
    const job = await newJob();
    await book(job.id);

    expect(h.deps.calls.distanceLookups).toEqual([{ base: BASE, address: OAK_ROAD }]);
    expect(await travelOf(job.id)).toEqual({
      roundTripKm: 25,
      outboundKm: 12.3,
      returnKm: 12.7,
      source: "calculated",
      setBy: null,
      setAt: Date.parse("2026-11-02T08:00:00Z"),
      method: "Fake maps (drive)",
      error: null,
      pending: false,
    });
  });

  it("adds up across a Job's Visits for the Office", async () => {
    const { h, newJob, book, job } = await setup();
    const j = await newJob();
    await book(j.id, "2026-11-03");
    h.deps.maps.defaultLegs = { outboundKm: 30.04, returnKm: 31.02 };
    await book(j.id, "2026-11-10");
    expect((await job(j.id)).travel).toEqual({ totalKm: 86.1, visitsMissingKm: 0 });
  });

  it("feeds the warranty claim, so a finished Visit no longer blocks it for missing km", async () => {
    const { call, newJob, book, reachSite, techCookie } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    await reachSite(visit.id);
    await call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Replaced element", location: here }, techCookie);
    const w = (await call("GET", `/api/jobs/${j.id}/warranty`)).body;
    expect(w.reasons ?? []).not.toContain("Missing km");
  });
});

describe("when the lookup fails", () => {
  it("flags the Visit km missing, retries on schedule, and fills it in once the maps service is back", async () => {
    const { h, newJob, book, travelOf, job } = await setup();
    const j = await newJob();
    h.deps.maps.failNext(1);
    await book(j.id);

    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: null, source: null, error: "Geoapify: Service unavailable", pending: true });
    expect((await job(j.id)).travel).toEqual({ totalKm: 0, visitsMissingKm: 1 });

    await h.scheduled(EVERY_15_MINUTES); // too soon: first retry is 5 minutes later
    expect(h.deps.calls.distanceLookups).toHaveLength(1);
    h.deps.clock.advanceMinutes(5);
    await h.scheduled(EVERY_15_MINUTES);
    expect(h.deps.calls.distanceLookups).toHaveLength(2);
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: 25, source: "calculated", error: null, pending: false });
  });

  it("doesn't retry a failure that won't fix itself, and says why", async () => {
    const { h, newJob, book, travelOf } = await setup();
    const j = await newJob();
    h.deps.maps.failNext(1, { retryable: false, message: "The maps service couldn't find the service address. Check it, or enter the km by hand." });
    await book(j.id);
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: null, pending: false, error: expect.stringContaining("couldn't find the service address") });
    h.deps.clock.advanceDays(2);
    await h.scheduled(EVERY_15_MINUTES);
    expect(h.deps.calls.distanceLookups).toHaveLength(1);
  });

  it("waits for a base address, then works out every Visit still missing km once it is saved", async () => {
    const { h, call, newJob, book, travelOf } = await setup({ base: null });
    const j = await newJob();
    await book(j.id);
    expect(h.deps.calls.distanceLookups).toHaveLength(0);
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: null, error: "Set the base address in Settings first.", pending: false });
    expect((await call("GET", "/api/settings/base-address")).body.travel).toEqual({ visitsMissingKm: 1, lastError: "Set the base address in Settings first." });

    await call("PUT", "/api/settings/base-address", { baseAddress: BASE });
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: 25, source: "calculated" });
  });

  it("lets the Office enter the km by hand, recorded as theirs", async () => {
    const { h, call, newJob, book, travelOf } = await setup();
    const j = await newJob();
    h.deps.maps.failNext(1);
    const visit = await book(j.id);

    const res = await call("PATCH", `/api/visits/${visit.id}/km`, { roundTripKm: 41.26 });
    expect(res.status).toBe(200);
    expect(res.body.travel).toMatchObject({ roundTripKm: 41.3, outboundKm: null, returnKm: null, source: "office", setBy: "Owner", error: null, pending: false });

    // A typed-in figure is never replaced by the scheduled retry.
    h.deps.clock.advanceMinutes(5);
    await h.scheduled(EVERY_15_MINUTES);
    expect(h.deps.calls.distanceLookups).toHaveLength(1);
    expect((await travelOf(j.id)).roundTripKm).toBe(41.3);

    const timeline = (await call("GET", `/api/jobs/${j.id}/timeline`)).body;
    expect(timeline.at(-1)).toMatchObject({ kind: "visit", by: "Owner", note: "Travel km entered by hand: 41.3 km (Tue 3 Nov 08:00 Visit; was missing)" });
  });

  it("lets the Office ask for the km to be worked out again", async () => {
    const { h, call, newJob, book } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    await call("PATCH", `/api/visits/${visit.id}/km`, { roundTripKm: 50 });
    h.deps.maps.defaultLegs = { outboundKm: 20, returnKm: 21 };

    const res = await call("PATCH", `/api/visits/${visit.id}/km`, { roundTripKm: null });
    expect(res.status).toBe(200);
    expect((await call("GET", `/api/jobs/${j.id}/visits`)).body[0].travel).toMatchObject({ roundTripKm: 41, source: "calculated", setBy: null });
  });

  it("rejects km that can't be right", async () => {
    const { call, newJob, book, techCookie } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    for (const roundTripKm of [-1, 2001, "40"]) {
      expect((await call("PATCH", `/api/visits/${visit.id}/km`, { roundTripKm })).body).toEqual({ error: "invalid_km" });
    }
    expect((await call("PATCH", `/api/visits/${visit.id}/km`, { roundTripKm: 40 }, techCookie)).status).toBe(403);
  });
});

describe("when the service address changes", () => {
  it("recalculates the Job's Visits and notes the change on the timeline", async () => {
    const { h, call, newJob, book, travelOf, job } = await setup();
    const j = await newJob();
    await book(j.id);
    h.deps.maps.legs.set("7 Harbour Steps, Seaview, South Africa", { outboundKm: 17.5, returnKm: 18.25 });

    const res = await call("PATCH", `/api/jobs/${j.id}/service-address`, { line: "7 Harbour Steps", suburb: "Seaview" });
    expect(res.status).toBe(200);
    expect(res.body.serviceAddress).toEqual({ line: "7 Harbour Steps", suburb: "Seaview" });
    expect(h.deps.calls.distanceLookups.at(-1)).toEqual({ base: BASE, address: "7 Harbour Steps, Seaview, South Africa" });
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: 35.75, outboundKm: 17.5, returnKm: 18.25, source: "calculated" });
    expect((await job(j.id)).travel.totalKm).toBe(35.8);

    const timeline = (await call("GET", `/api/jobs/${j.id}/timeline`)).body;
    expect(timeline.at(-1)).toMatchObject({ kind: "address", note: "Service address changed: 14 Kettle Lane, Milkwood → 7 Harbour Steps, Seaview" });
  });

  it("keeps km a person typed in", async () => {
    const { h, call, newJob, book, travelOf } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    await call("PATCH", `/api/visits/${visit.id}/km`, { roundTripKm: 44 });
    await call("PATCH", `/api/jobs/${j.id}/service-address`, { line: "7 Harbour Steps", suburb: "Seaview" });
    expect(h.deps.calls.distanceLookups).toHaveLength(1);
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: 44, source: "office" });
  });

  it("doesn't touch the km of a closed Job", async () => {
    const { h, call, newJob, book, reachSite, techCookie, travelOf } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    await reachSite(visit.id);
    await call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Replaced element", location: here }, techCookie);
    for (const step of ["checked", "claimed"]) expect((await call("POST", `/api/jobs/${j.id}/step`, { step })).status).toBe(200);

    await call("PATCH", `/api/jobs/${j.id}/service-address`, { line: "7 Harbour Steps", suburb: "Seaview" });
    expect(h.deps.calls.distanceLookups).toHaveLength(1);
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: 25, source: "calculated" });
    expect((await call("PATCH", `/api/visits/${visit.id}/km`, { roundTripKm: null })).body).toEqual({ error: "km_frozen" });
  });

  it("needs a line or a suburb", async () => {
    const { call, newJob } = await setup();
    const j = await newJob();
    expect((await call("PATCH", `/api/jobs/${j.id}/service-address`, { line: " ", suburb: "" })).body).toEqual({ error: "service_address_required" });
  });
});

describe("Technician override at close-out", () => {
  it("shows the Technician the km, and records their figure and that it was theirs", async () => {
    const { call, newJob, book, reachSite, techCookie, travelOf } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    expect((await call("GET", `/api/my/visits/${visit.id}`, undefined, techCookie)).body.travel).toEqual({ roundTripKm: 25, source: "calculated" });

    await reachSite(visit.id);
    const res = await call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Replaced element", location: here, roundTripKm: 31.04 }, techCookie);
    expect(res.status).toBe(200);
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: 31, outboundKm: null, returnKm: null, source: "technician", setBy: "TechOne" });
    const timeline = (await call("GET", `/api/jobs/${j.id}/timeline`)).body;
    expect(timeline).toContainEqual(expect.objectContaining({ kind: "visit", by: "TechOne", note: "TechOne entered travel km: 31.0 km (Tue 3 Nov 08:00 Visit)" }));
  });

  it("leaves the calculated km alone when the Technician doesn't send one", async () => {
    const { call, newJob, book, reachSite, techCookie, travelOf } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    await reachSite(visit.id);
    await call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Replaced element", location: here }, techCookie);
    expect(await travelOf(j.id)).toMatchObject({ roundTripKm: 25, source: "calculated" });
  });

  it("rejects an impossible figure without closing the Visit", async () => {
    const { call, newJob, book, reachSite, techCookie, visits } = await setup();
    const j = await newJob();
    const visit = await book(j.id);
    await reachSite(visit.id);
    const res = await call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Replaced element", location: here, roundTripKm: 5000 }, techCookie);
    expect(res.body).toEqual({ error: "invalid_km" });
    expect((await visits(j.id))[0].status).toBe("On site");
  });
});
