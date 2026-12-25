import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

const here = { lat: -34.5000, lng: 18.5000, accuracyMeters: 12 };
const nearer = { lat: -34.4861, lng: 18.5088, accuracyMeters: 8 };
const rows = async () => (await env.DB.prepare("SELECT COUNT(*) AS n FROM visit_position").first<{ n: number }>())!.n;

async function setup() {
  const h = harness({ liveMap: true });
  let owner = await h.setupOwner();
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
  const techTwo = await addTech("TechTwo");
  const visit = (await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: techOne.user.id, date: "2026-11-02", startTime: "10:00" })).body.visit;
  const tap = (to: string, location: unknown = here, cookie = techOne.cookie) => call("POST", `/api/my/visits/${visit.id}/status`, { to, location }, cookie);
  const report = (location: unknown = nearer, cookie = techOne.cookie, id = visit.id) => call("POST", `/api/my/visits/${id}/position`, location, cookie);
  const live = () => call("GET", "/api/live");
  return { h, call, techOne, techTwo, job, visit, tap, report, live, refresh: async () => (owner = await h.signIn("owner@example.co.za")) };
}

describe("reporting a position while on the way", () => {
  it("shows the Office each en-route Technician with their latest position, destination and when they set off", async () => {
    const { h, tap, report, live, job, visit, techOne } = await setup();
    await tap("On my way");
    h.deps.clock.advanceMinutes(1);

    const res = await report(nearer);
    const board = (await live()).body;

    expect(res.status).toBe(200);
    expect(board).toEqual([
      {
        visitId: visit.id,
        jobId: job.id,
        jobNumber: job.number,
        technician: { id: techOne.user.id, name: "TechOne" },
        customerName: "Nandi Example",
        destination: { line: "14 Kettle Lane", suburb: "Milkwood" },
        startedAt: Date.parse("2026-11-02T08:00:00Z"),
        position: { lat: nearer.lat, lng: nearer.lng, accuracyMeters: 8, at: Date.parse("2026-11-02T08:01:00Z") },
      },
    ]);
  });

  it("shows the position from the On my way tap straight away", async () => {
    const { tap, live } = await setup();

    await tap("On my way", here);

    expect((await live()).body[0].position).toMatchObject({ lat: here.lat, lng: here.lng });
  });

  it("lists a Technician who tapped On my way without location, with no position yet", async () => {
    const { tap, live } = await setup();

    await tap("On my way", null);

    expect((await live()).body[0]).toMatchObject({ technician: { name: "TechOne" }, position: null });
  });

  it("keeps only the latest position, with no movement history", async () => {
    const { tap, report, live } = await setup();
    await tap("On my way");
    await report({ lat: -34.05, lng: 18.42, accuracyMeters: 10 });
    await report({ lat: -34.04, lng: 18.43, accuracyMeters: 10 });
    await report(nearer);

    expect((await live()).body[0].position).toMatchObject({ lat: nearer.lat, lng: nearer.lng });
    expect(await rows()).toBe(1);
  });

  it.each([
    ["not yet on the way", []],
    ["already on site", ["On my way", "On site"]],
  ])("is refused when the Visit is %s", async (_n, taps) => {
    const { tap, report, live } = await setup();
    for (const to of taps) await tap(to);
    const before = await rows();

    const res = await report(nearer);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("not_on_the_way");
    expect(await rows()).toBe(before);
    expect((await live()).body).toEqual([]);
  });

  it.each([
    ["missing coordinates", {}],
    ["coordinates out of range", { lat: 95, lng: 18 }],
    ["text coordinates", { lat: "x", lng: "y" }],
  ])("is refused with %s", async (_n, body) => {
    const { tap, report } = await setup();
    await tap("On my way");

    const res = await report(body);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("invalid_location");
  });
});

describe("when reporting stops", () => {
  it("deletes the position as soon as the Technician is on site", async () => {
    const { tap, report, live } = await setup();
    await tap("On my way");
    await report(nearer);

    await tap("On site");

    expect((await live()).body).toEqual([]);
    expect(await rows()).toBe(0);
  });

  it("deletes the position if the On my way tap is undone", async () => {
    const { call, tap, live, visit, techOne } = await setup();
    await tap("On my way");

    await call("POST", `/api/my/visits/${visit.id}/undo`, undefined, techOne.cookie);

    expect((await live()).body).toEqual([]);
    expect(await rows()).toBe(0);
  });

  it("goes back to waiting for a position when an On site tap is undone", async () => {
    const { call, tap, live, visit, techOne } = await setup();
    await tap("On my way");
    await tap("On site");

    await call("POST", `/api/my/visits/${visit.id}/undo`, undefined, techOne.cookie);

    expect((await live()).body[0]).toMatchObject({ visitId: visit.id, position: null });
  });

  it("drops positions older than 6 hours, so a phone that went flat doesn't leave a stale pin", async () => {
    const { h, tap, live, refresh } = await setup();
    await tap("On my way");
    h.deps.clock.advanceMinutes(6 * 60 + 1);
    await refresh();

    const board = (await live()).body;

    expect(board[0].position).toBeNull();
    expect(await rows()).toBe(0);
  });

  it("does not let the Office reassign a Visit whose Technician has already set off", async () => {
    const { call, tap, live, visit, techTwo } = await setup();
    await tap("On my way");

    const res = await call("PATCH", `/api/visits/${visit.id}`, { technicianId: techTwo.user.id });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe("visit_not_editable");
    expect((await live()).body[0].technician.name).toBe("TechOne");
  });
});

describe("access", () => {
  it("only the assigned Technician can report, and only the Office can see the live view", async () => {
    const { h, call, tap, report, visit, techTwo, techOne } = await setup();
    await tap("On my way");

    expect((await report(nearer, techTwo.cookie)).status).toBe(404);
    expect((await report(nearer, techOne.cookie, "missing")).status).toBe(404);
    expect((await call("POST", `/api/my/visits/${visit.id}/position`, nearer)).status).toBe(403);
    expect((await call("GET", "/api/live", undefined, techOne.cookie)).status).toBe(403);
    expect((await h.callRaw("GET", "/api/live", undefined, {})).status).toBe(401);
  });
});
