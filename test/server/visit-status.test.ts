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
  const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const job = (
    await call("POST", "/api/jobs", {
      customerId: customer.id,
      serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
      leadChannel: "Repeat",
      warranty: false,
      feeBeforeVisit: false,
      appliance: { type: "Oven" },
      reportedFault: "Not heating",
    })
  ).body;
  const techOne = await addTech("TechOne");
  const visit = (await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: techOne.user.id, date: "2026-11-02", startTime: "10:00" })).body.visit;
  const tap = (to: string, location?: unknown, cookie = techOne.cookie, id = visit.id) => call("POST", `/api/my/visits/${id}/status`, { to, location }, cookie);
  const here = { lat: -34.5000, lng: 18.5000, accuracyMeters: 18 };
  const closeOut = (location?: unknown) =>
    call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Fitted thermocouple", partsUsed: [], partsNeeded: [], location }, techOne.cookie);
  return { h, owner, call, addTech, job, visit, techOne, tap, here, closeOut };
}

describe("one-tap Visit status", () => {
  it("moves Scheduled → On my way → On site → Done, stamping time and location each time", async () => {
    const { h, tap, here, closeOut } = await setup({ liveMap: true });

    const a = await tap("On my way", here);
    h.deps.clock.advanceMinutes(20);
    const b = await tap("On site", { lat: -34.51, lng: 18.51, accuracyMeters: 9 });
    h.deps.clock.advanceMinutes(45);
    const c = await closeOut(here);

    expect([a.status, b.status, c.status]).toEqual([200, 200, 200]);
    expect(a.body).toMatchObject({ status: "On my way", nextStatus: "On site", canUndo: true });
    expect(b.body).toMatchObject({ status: "On site", nextStatus: "Done" });
    expect(c.body).toMatchObject({ status: "Done", nextStatus: null });
    expect(c.body.stamps).toEqual([
      { status: "On my way", at: Date.parse("2026-11-02T08:00:00Z"), lat: here.lat, lng: here.lng, accuracyMeters: 18 },
      { status: "On site", at: Date.parse("2026-11-02T08:20:00Z"), lat: -34.51, lng: 18.51, accuracyMeters: 9 },
      { status: "Done", at: Date.parse("2026-11-02T09:05:00Z"), lat: here.lat, lng: here.lng, accuracyMeters: 18 },
    ]);
  });

  it("still changes the status when location is denied, recording that no location was given", async () => {
    const { tap } = await setup();

    const res = await tap("On my way", null);

    expect(res.status).toBe(200);
    expect(res.body.stamps).toEqual([{ status: "On my way", at: expect.any(Number), lat: null, lng: null, accuracyMeters: null }]);
  });

  it("refuses Done from the status button: finishing a Visit goes through the close-out", async () => {
    const { tap, here } = await setup();
    await tap("On my way", here);
    await tap("On site", here);

    const res = await tap("Done", here);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("close_out_required");
  });

  it.each([
    ["skipping a step", "On site"],
    ["going straight to Done", "Done"],
    ["an unknown status", "Teleported"],
  ])("refuses %s", async (_n, to) => {
    const { tap } = await setup();

    const res = await tap(to);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("transition_not_allowed");
  });

  it("refuses coordinates that aren't real", async () => {
    const { tap } = await setup({ liveMap: true });

    expect((await tap("On my way", { lat: 95, lng: 18, accuracyMeters: 5 })).body.error).toBe("invalid_location");
    expect((await tap("On my way", { lat: "x", lng: 18 })).body.error).toBe("invalid_location");
  });

  it("shows the Office the Visit's status and times on the board, the Job and the timeline", async () => {
    const { h, call, tap, here, job, visit } = await setup();
    await tap("On my way", here);
    h.deps.clock.advanceMinutes(20);
    await tap("On site", here);

    const board = (await call("GET", "/api/schedule?from=2026-11-02&to=2026-11-02")).body.visits[0];
    const visits = (await call("GET", `/api/jobs/${job.id}/visits`)).body;
    const timeline = (await call("GET", `/api/jobs/${job.id}/timeline`)).body;

    expect(board.status).toBe("On site");
    expect(visits[0]).toMatchObject({ id: visit.id, status: "On site" });
    expect(visits[0].stamps.map((s: { status: string }) => s.status)).toEqual(["On my way", "On site"]);
    expect(timeline.filter((e: { kind: string }) => e.kind === "visit").map((e: { note: string }) => e.note)).toEqual([
      "Visit booked: Mon 2 Nov 10:00 with TechOne",
      "TechOne is on the way (Mon 2 Nov 10:00 Visit)",
      "TechOne arrived on site (Mon 2 Nov 10:00 Visit)",
    ]);
  });
});

describe("undoing an accidental tap", () => {
  it("steps back one status within 2 minutes and removes that stamp", async () => {
    const { h, call, tap, here, visit, techOne } = await setup();
    await tap("On my way", here);
    h.deps.clock.advanceMinutes(10);
    await tap("On site", here);
    h.deps.clock.advanceMinutes(1);

    const res = await call("POST", `/api/my/visits/${visit.id}/undo`, undefined, techOne.cookie);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "On my way", nextStatus: "On site" });
    expect(res.body.stamps.map((s: { status: string }) => s.status)).toEqual(["On my way"]);
  });

  it("goes back to Scheduled from On my way, ready for a fresh tap", async () => {
    const { call, tap, here, visit, techOne } = await setup();
    await tap("On my way", here);

    const res = await call("POST", `/api/my/visits/${visit.id}/undo`, undefined, techOne.cookie);

    expect(res.body).toMatchObject({ status: "Scheduled", stamps: [], canUndo: false });
    expect((await tap("On my way", here)).status).toBe(200);
  });

  it("is refused after 2 minutes, and when there is nothing to undo", async () => {
    const { h, call, tap, here, visit, techOne } = await setup();
    expect((await call("POST", `/api/my/visits/${visit.id}/undo`, undefined, techOne.cookie)).body.error).toBe("nothing_to_undo");
    await tap("On my way", here);
    h.deps.clock.advanceMinutes(3);

    expect((await call("POST", `/api/my/visits/${visit.id}/undo`, undefined, techOne.cookie)).body.error).toBe("undo_window_passed");
  });
});

describe("access and the Job", () => {
  it("a Technician cannot change another Technician's Visit", async () => {
    const { addTech, tap, here, visit } = await setup();
    const techTwo = await addTech("TechTwo");

    expect((await tap("On my way", here, techTwo.cookie)).status).toBe(404);
    expect((await tap("On my way", here, techTwo.cookie, "missing")).status).toBe(404);
  });

  it("Office users cannot use the Technician status endpoints", async () => {
    const { owner, tap, here } = await setup();

    expect((await tap("On my way", here, owner)).status).toBe(403);
  });

  it("a Visit's status taps don't move the Job's own status", async () => {
    const { call, tap, here, job } = await setup();
    await tap("On my way", here);

    expect((await call("GET", `/api/jobs/${job.id}`)).body.status).toBe("In progress");
  });

  it("Done Visits and moved Visits: a Done Visit can't be moved by the Office", async () => {
    const { call, tap, here, visit, closeOut } = await setup();
    await tap("On my way", here);
    await tap("On site", here);
    await closeOut(here);

    expect((await call("PATCH", `/api/visits/${visit.id}`, { startTime: "12:00" })).status).toBe(400);
  });

  it("shows the status buttons' state on the Technician's Visit and day list", async () => {
    const { call, tap, here, visit, techOne } = await setup();
    await tap("On my way", here);

    const detail = (await call("GET", `/api/my/visits/${visit.id}`, undefined, techOne.cookie)).body;
    const day = (await call("GET", "/api/my/visits?date=2026-11-02", undefined, techOne.cookie)).body;

    expect(detail).toMatchObject({ status: "On my way", nextStatus: "On site", canUndo: true });
    expect(day[0].status).toBe("On my way");
  });
});
