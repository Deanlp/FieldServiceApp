import { describe, expect, it } from "vitest";
import type { Features } from "../../src/domain/features";
import { harness } from "../support/auth";

const JPEG = (extra = 16) => {
  const b = new Uint8Array(4 + extra);
  b.set([0xff, 0xd8, 0xff, 0xe0]);
  return b;
};
const here = { lat: -34.5000, lng: 18.5000, accuracyMeters: 12 };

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
  const techTwo = await addTech("TechTwo");
  const book = async (techId: string, date: string) => (await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: techId, date, startTime: "08:00" })).body.visit;
  const onSite = async (visit: { id: string }, cookie = techOne.cookie) => {
    await call("POST", `/api/my/visits/${visit.id}/status`, { to: "On my way", location: here }, cookie);
    await call("POST", `/api/my/visits/${visit.id}/status`, { to: "On site", location: here }, cookie);
  };
  const closeOut = (visit: { id: string }, body: Record<string, unknown> = {}, cookie = techOne.cookie) =>
    call("POST", `/api/my/visits/${visit.id}/close-out`, { workNotes: "Replaced thermocouple, tested OK", partsUsed: [], partsNeeded: [], location: here, ...body }, cookie);
  const upload = (visit: { id: string }, bytes: Uint8Array, type = "image/jpeg", cookie = techOne.cookie) =>
    h.callRaw("POST", `/api/my/visits/${visit.id}/photos`, bytes as unknown as BodyInit, { "content-type": type }, cookie);
  return { h, owner, call, techOne, techTwo, job, book, onSite, closeOut, upload };
}

describe("finishing a Visit", () => {
  it("saves notes, fault category and parts, marks the Visit Done with a stamp, and updates the Job", async () => {
    const { call, job, book, onSite, closeOut, techOne } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);

    const res = await closeOut(visit, {
      workNotes: "  Replaced thermocouple, tested OK  ",
      faultCategory: "thermocouple / flame failure",
      partsUsed: [{ partNumber: " 818650277 ", description: "Thermocouple", quantity: 1 }, { partNumber: "810930075", description: "Ignitor", quantity: 2 }],
      partsNeeded: [],
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "Done", nextStatus: null, canUndo: true });
    expect(res.body.stamps.map((s: { status: string }) => s.status)).toEqual(["On my way", "On site", "Done"]);

    const visits = (await call("GET", `/api/jobs/${job.id}/visits`)).body;
    expect(visits[0]).toMatchObject({
      status: "Done",
      closeOut: {
        workNotes: "Replaced thermocouple, tested OK",
        partsUsed: [{ partNumber: "818650277", description: "Thermocouple", quantity: 1 }, { partNumber: "810930075", description: "Ignitor", quantity: 2 }],
        partsNeeded: [],
        photos: [],
      },
    });
    expect((await call("GET", `/api/jobs/${job.id}`)).body).toMatchObject({ faultCategory: "Thermocouple / flame failure", partsNeeded: false });
    const timeline = (await call("GET", `/api/jobs/${job.id}/timeline`)).body.map((e: { note: string | null }) => e.note);
    expect(timeline).toContain("TechOne finished the Visit (Mon 2 Nov 08:00 Visit)");
  });

  it("flags parts still needed to finish the repair, and the Office sees the marker", async () => {
    const { call, job, book, onSite, closeOut, techOne } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);

    await closeOut(visit, { partsNeeded: [{ partNumber: "NEW-123", description: "Oven door glass", quantity: 1 }] });

    expect((await call("GET", `/api/jobs/${job.id}`)).body.partsNeeded).toBe(true);
    expect((await call("GET", "/api/jobs")).body[0].partsNeeded).toBe(true);
    expect((await call("GET", `/api/jobs/${job.id}/visits`)).body[0].closeOut.partsNeeded).toEqual([
      { partNumber: "NEW-123", description: "Oven door glass", quantity: 1 },
    ]);
  });

  it("only works once the Technician is on site, and only once", async () => {
    const { book, closeOut, onSite, techOne } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");

    expect((await closeOut(visit)).body.error).toBe("transition_not_allowed");
    await onSite(visit);
    expect((await closeOut(visit)).status).toBe(200);
    expect((await closeOut(visit)).body.error).toBe("transition_not_allowed");
  });

  it.each([
    ["no work notes", { workNotes: "  " }, "work_notes_required"],
    ["an unknown fault category", { faultCategory: "Gremlins" }, "unknown_fault_category"],
    ["a part with no number", { partsUsed: [{ partNumber: "", description: "Thermocouple", quantity: 1 }] }, "invalid_part"],
    ["a part with no description", { partsUsed: [{ partNumber: "1", description: " ", quantity: 1 }] }, "invalid_part"],
    ["a zero quantity", { partsNeeded: [{ partNumber: "1", description: "Seal", quantity: 0 }] }, "invalid_part"],
    ["a fractional quantity", { partsUsed: [{ partNumber: "1", description: "Seal", quantity: 1.5 }] }, "invalid_part"],
    ["bad coordinates", { location: { lat: 200, lng: 0 } }, "invalid_location"],
  ])("refuses a close-out with %s and leaves the Visit open", async (_n, overrides, error) => {
    const { call, book, onSite, closeOut, techOne } = await setup({ liveMap: true });
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);

    const res = await closeOut(visit, overrides);

    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
    expect((await call("GET", `/api/my/visits/${visit.id}`, undefined, techOne.cookie)).body.status).toBe("On site");
  });

  it("still finishes when location is unavailable", async () => {
    const { book, onSite, closeOut, techOne } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);

    const res = await closeOut(visit, { location: null });

    expect(res.body.stamps.at(-1)).toMatchObject({ status: "Done", lat: null, lng: null });
  });

  it("belongs to the assigned Technician only, and not to the Office", async () => {
    const { book, onSite, closeOut, techOne, techTwo, owner } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);

    expect((await closeOut(visit, {}, techTwo.cookie)).status).toBe(404);
    expect((await closeOut(visit, {}, owner)).status).toBe(403);
  });
});

describe("photos", () => {
  it("uploads from the phone while on site, and the same bytes come back to the Technician and the Office", async () => {
    const { h, call, job, book, onSite, upload, techOne, owner } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);
    const bytes = JPEG(100);
    bytes[50] = 7;

    const res = await upload(visit, bytes);

    expect(res.status).toBe(201);
    const { id } = (await res.json()) as { id: string };
    for (const cookie of [techOne.cookie, owner]) {
      const got = await h.callRaw("GET", `/api/photos/${id}`, undefined, {}, cookie);
      expect(got.status).toBe(200);
      expect(got.headers.get("content-type")).toBe("image/jpeg");
      expect(got.headers.get("cache-control")).toContain("private");
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    }
    expect((await call("GET", `/api/jobs/${job.id}/visits`)).body[0].closeOut.photos).toEqual([{ id }]);
  });

  it("is refused before the Technician is on site", async () => {
    const { book, upload, techOne } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");

    expect((await upload(visit, JPEG())).status).toBe(400);
  });

  it("is private: nobody signed out, and no Technician without a Visit on that Job, can see it", async () => {
    const { h, call, book, onSite, upload, techOne, techTwo } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);
    const { id } = (await (await upload(visit, JPEG())).json()) as { id: string };

    expect((await h.callRaw("GET", `/api/photos/${id}`, undefined, {})).status).toBe(401);
    expect((await h.callRaw("GET", `/api/photos/${id}`, undefined, {}, techTwo.cookie)).status).toBe(404);
    // Once TechTwo has a Visit on the same Job she may see the history.
    await call("POST", `/api/jobs/${(await call("GET", "/api/jobs")).body[0].id}/visits`, { technicianId: techTwo.user.id, date: "2026-11-09", startTime: "08:00" });
    expect((await h.callRaw("GET", `/api/photos/${id}`, undefined, {}, techTwo.cookie)).status).toBe(200);
  });

  it("only accepts real JPEG, PNG or WebP images, up to 6 MB, and 12 per Visit", async () => {
    const { book, onSite, upload, techOne } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);

    expect((await upload(visit, new TextEncoder().encode("<script>alert(1)</script>"), "image/jpeg")).status).toBe(415);
    expect((await upload(visit, JPEG(), "text/html")).status).toBe(415);
    expect((await upload(visit, JPEG(6 * 1024 * 1024))).status).toBe(413);
    for (let i = 0; i < 12; i++) expect((await upload(visit, JPEG())).status).toBe(201);
    const over = await upload(visit, JPEG());
    expect(over.status).toBe(400);
    expect(((await over.json()) as { error: string }).error).toBe("too_many_photos");
  });

  it("can be removed by the Technician until the Visit is Done", async () => {
    const { h, book, onSite, upload, closeOut, techOne } = await setup();
    const visit = await book(techOne.user.id, "2026-11-02");
    await onSite(visit);
    const { id } = (await (await upload(visit, JPEG())).json()) as { id: string };

    const del = await h.callRaw("DELETE", `/api/my/visits/${visit.id}/photos/${id}`, undefined, {}, techOne.cookie);
    expect(del.status).toBe(200);
    expect((await h.callRaw("GET", `/api/photos/${id}`, undefined, {}, techOne.cookie)).status).toBe(404);

    const again = (await (await upload(visit, JPEG())).json()) as { id: string };
    await closeOut(visit);
    expect((await h.callRaw("DELETE", `/api/my/visits/${visit.id}/photos/${again.id}`, undefined, {}, techOne.cookie)).status).toBe(400);
  });
});

describe("history for the next Visit", () => {
  it("shows earlier notes, parts and photos to the next Technician, and still no prices or billing details", async () => {
    const { call, book, onSite, closeOut, upload, techOne, techTwo } = await setup();
    const first = await book(techOne.user.id, "2026-11-02");
    await onSite(first);
    const photo = (await (await upload(first, JPEG())).json()) as { id: string };
    await closeOut(first, {
      workNotes: "Assessed: door glass cracked",
      partsUsed: [{ partNumber: "810930075", description: "Ignitor", quantity: 1 }],
      partsNeeded: [{ partNumber: "NEW-123", description: "Oven door glass", quantity: 1 }],
    });
    const second = await book(techTwo.user.id, "2026-11-09");

    const detail = (await call("GET", `/api/my/visits/${second.id}`, undefined, techTwo.cookie)).body;

    expect(detail.pastVisits).toEqual([
      {
        id: first.id,
        date: "2026-11-02",
        startTime: "08:00",
        status: "Done",
        technicianName: "TechOne",
        workNotes: "Assessed: door glass cracked",
        partsUsed: [{ partNumber: "810930075", description: "Ignitor", quantity: 1 }],
        partsNeeded: [{ partNumber: "NEW-123", description: "Oven door glass", quantity: 1 }],
        photos: [{ id: photo.id }],
      },
    ]);
  });

  it("gives Technicians the fault categories to choose from", async () => {
    const { call, techOne, owner } = await setup();

    const res = await call("GET", "/api/my/fault-categories", undefined, techOne.cookie);

    expect(res.body).toContain("Thermocouple / flame failure");
    expect((await call("GET", "/api/my/fault-categories", undefined, owner)).status).toBe(403);
  });
});
