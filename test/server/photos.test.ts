import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

/** Photos hang on a job and say what is on them (#48, ADR 0020). */

const TODAY = "2026-11-02";
const JPEG = (extra = 16, mark = 0) => {
  const b = new Uint8Array(4 + extra);
  b.set([0xff, 0xd8, 0xff, 0xe0, mark]);
  return b;
};

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const addTech = async (name: string) => {
    const user = (await call("POST", "/users", { name, email: `${name.toLowerCase()}@example.co.za`, role: "technician" })).body;
    return { id: user.id as string, cookie: await h.signIn(`${name.toLowerCase()}@example.co.za`) };
  };
  const one = await addTech("TechOne");
  const two = await addTech("TechTwo");
  const contact = (await call("POST", "/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = async (more: object = {}) =>
    (await call("POST", "/jobs", { customerId: contact.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Cold", ...more })).body as { id: string; number: number };
  const job = await newJob();
  const book = async (tech = one, on = job, date = TODAY) => (await call("POST", `/jobs/${on.id}/visits`, { technicianId: tech.id, date })).body as { id: string };
  const report = (visit: { id: string }, tech = one) => call("POST", `/my/visits/${visit.id}/close-out`, { result: "Finished", workNotes: "Replaced the element" }, tech.cookie);
  /** Sends a photo as a technician, or as the owner without one, and says what came back. */
  const add = async ({ id = crypto.randomUUID(), kind = "plate", on = job, visit, tech, bytes = JPEG(), type = "image/jpeg" }: { id?: string; kind?: string; on?: { id: string }; visit?: { id: string }; tech?: { cookie: string }; bytes?: Uint8Array; type?: string } = {}) => {
    const res = await h.callRaw("PUT", `/api${tech ? "/my" : ""}/jobs/${on.id}/photos/${id}?kind=${kind}${visit ? `&visit=${visit.id}` : ""}`, bytes as unknown as BodyInit, { "content-type": type }, tech?.cookie ?? owner);
    return { id, status: res.status, error: ((await res.json()) as { error?: string }).error };
  };
  const photos = async (on = job) => (await call("GET", `/jobs/${on.id}/photos`)).body as { id: string; kind: string | null; by: string; at: number; canRemove: boolean }[];
  const open = async (id: string, cookie?: string) => (await h.callRaw("GET", `/api/photos/${id}`, undefined, {}, cookie)).status;
  const history = async () => (await call("GET", `/jobs/${job.id}/timeline`)).body.map((e: { by: string; note: string | null }) => `${e.by}: ${e.note}`) as string[];
  const visitOf = (id: string) => env.DB.prepare("SELECT visit_id FROM photo WHERE id = ?").bind(id).first("visit_id");
  /** The pictures themselves, of this Job. */
  const stored = async (on = job) => (await env.PHOTOS.list({ prefix: `jobs/${on.id}/` })).objects.length;
  return { h, owner, call, one, two, job, newJob, book, report, add, photos, open, history, visitOf, stored };
}

describe("adding a photo", () => {
  it("saves what is on it, who added it and when, and gives the same bytes back", async () => {
    const { h, owner, one, book, add, photos, visitOf } = await setup();
    const visit = await book();
    const bytes = JPEG(100, 7);
    const { id, status } = await add({ tech: one, visit, bytes });
    expect(status).toBe(201);
    expect(await photos()).toEqual([{ id, kind: "plate", by: "TechOne", at: h.deps.clock.now(), canRemove: false }]);
    expect(await visitOf(id)).toBe(visit.id);
    for (const cookie of [one.cookie, owner]) {
      const got = await h.callRaw("GET", `/api/photos/${id}`, undefined, {}, cookie);
      expect([got.status, got.headers.get("content-type"), got.headers.get("cache-control")]).toEqual([200, "image/jpeg", "no-store"]);
      expect(new Uint8Array(await got.arrayBuffer())).toEqual(bytes);
    }
  });

  it("works for the Office without a Visit, and for a Technician from the Job, also after the report and on a closed Job", async () => {
    const { call, job, one, book, report, add, photos, visitOf } = await setup();
    const office = await add({ kind: "release" });
    expect([office.status, await visitOf(office.id)]).toEqual([201, null]);
    const visit = await book();
    await report(visit);
    expect((await add({ tech: one })).status).toBe(201);
    await call("POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" });
    // One that waited for a signal still counts.
    expect((await add({ tech: one, visit, kind: "fault" })).status).toBe(201);
    expect((await add({ kind: "appliance" })).status).toBe(201);
    expect((await photos()).map((p) => p.kind)).toEqual(["appliance", "fault", "plate", "release"]);
  });

  it("adds the same photo once, however often it is sent", async () => {
    const { one, two, book, newJob, add, photos, stored } = await setup();
    const visit = await book();
    const first = await add({ tech: one, visit });
    const again = await add({ id: first.id, tech: one, visit });
    expect([first.status, again.status]).toEqual([201, 200]);
    const id = crypto.randomUUID();
    const both = await Promise.all([add({ id, tech: one }), add({ id, tech: one })]);
    expect(both.every((r) => r.status < 300)).toBe(true);
    expect((await photos()).map((p) => p.id)).toEqual([id, first.id]);

    // Somebody else's photo can't be taken over with its id.
    const other = await newJob();
    await book(two, other);
    expect(await add({ id, tech: two, on: other })).toEqual({ id, status: 400, error: "invalid_photo_id" });
    expect(await add({ id })).toEqual({ id, status: 400, error: "invalid_photo_id" });
    expect([(await photos(other)).length, await stored(other), await stored()]).toEqual([0, 0, 2]);
  });

  it("only takes real JPEG, PNG or WebP pictures of up to 6 MB, of a kind that it knows", async () => {
    const { add, photos, stored } = await setup();
    expect(await add({ bytes: new TextEncoder().encode("<script>alert(1)</script>") })).toMatchObject({ status: 415, error: "unsupported_image" });
    expect(await add({ type: "text/html" })).toMatchObject({ status: 415 });
    expect(await add({ bytes: JPEG(6 * 1024 * 1024) })).toMatchObject({ status: 413, error: "photo_too_large" });
    for (const kind of ["", "selfie"]) expect(await add({ kind })).toMatchObject({ status: 400, error: "unknown_photo_kind" });
    expect(await add({ id: "../../other" })).toMatchObject({ error: expect.any(String) });
    expect(await add({ id: "photo-1" })).toMatchObject({ status: 400, error: "invalid_photo_id" });
    expect([await photos(), await stored()]).toEqual([[], 0]);
  });

  it("stops at 100 on one Job", async () => {
    const { add } = await setup();
    const { id } = await add();
    const copy = env.DB.prepare("INSERT INTO photo SELECT ?, business_id, job_id, visit_id, kind, kind_at, r2_key, content_type, size_bytes, added_by, added_at FROM photo WHERE id = ?");
    await env.DB.batch(Array.from({ length: 98 }, (_, i) => copy.bind(`p${i}`, id)));
    expect((await add()).status).toBe(201);
    expect(await add()).toMatchObject({ status: 400, error: "too_many_photos" });
  });
});

describe("who can see and add a photo", () => {
  it("nobody signed out, and no Technician without a Visit on that Job", async () => {
    const { call, owner, one, two, job, book, report, add, open, photos } = await setup();
    const visit = await book();
    const { id } = await add({ tech: one, visit });
    expect([await open(id), await open(id, two.cookie), await open(id, one.cookie), await open(id, owner)]).toEqual([401, 404, 200, 200]);
    expect(await add({ tech: two })).toMatchObject({ status: 404, error: "not_found" });
    for (const method of ["GET", "PATCH"]) expect((await call(method, `/jobs/${job.id}/photos${method === "PATCH" ? `/${id}` : ""}`, method === "PATCH" ? { kind: "fault" } : undefined, two.cookie)).status).toBe(403);
    expect((await call("DELETE", `/my/jobs/${job.id}/photos/${id}`, undefined, two.cookie)).body).toEqual({ error: "photo_not_editable" });
    expect(await photos()).toHaveLength(1);

    // With a Visit of their own on it, the Job comes with everything that is on it.
    await report(visit);
    await book(two, job, "2026-11-09");
    expect(await open(id, two.cookie)).toBe(200);
    expect((await call("GET", `/my/jobs/${job.id}`, undefined, two.cookie)).body.photos).toMatchObject([{ id, kind: "plate", by: "TechOne", canRemove: false }]);
  });

  it("a photo that comes in after the Visit went to somebody else, or was taken off, is still added to the Job", async () => {
    const { call, one, two, book, add, photos, visitOf, open } = await setup();
    const visit = await book();
    await call("PATCH", `/visits/${visit.id}`, { technicianId: two.id });
    const late = await add({ tech: one, visit });
    expect([late.status, await visitOf(late.id)]).toEqual([201, null]);
    await call("DELETE", `/visits/${visit.id}`);
    expect((await add({ tech: two, visit, kind: "fault" })).status).toBe(201);
    expect((await photos()).map((p) => p.by)).toEqual(["TechTwo", "TechOne"]);
    // Seeing the Job is another matter: that ended with the Visit.
    expect([await open(late.id, one.cookie), (await add({ tech: one, on: { id: "missing" } })).status]).toEqual([404, 404]);
  });

  it("a photo never names the Visit of somebody else", async () => {
    const { one, two, newJob, book, add, visitOf } = await setup();
    const theirs = await book(two, await newJob());
    await book(one);
    const { id, status } = await add({ tech: one, visit: theirs });
    expect([status, await visitOf(id)]).toEqual([201, null]);
  });
});

describe("the places at the top of a Job", () => {
  it("a new rating plate goes before the one that was there, which stays", async () => {
    const { h, call, one, job, book, add, photos } = await setup();
    await book();
    const old = await add({ tech: one });
    h.deps.clock.advanceMinutes(1);
    const now = await add({ tech: one });
    h.deps.clock.advanceMinutes(1);
    const fault = await add({ tech: one, kind: "fault" });
    expect((await photos()).map((p) => [p.id, p.kind])).toEqual([[fault.id, "fault"], [now.id, "plate"], [old.id, "plate"]]);
    // Whatever the Office labels last is the one that counts, also when the picture itself is older.
    h.deps.clock.advanceMinutes(1);
    await call("PATCH", `/jobs/${job.id}/photos/${old.id}`, { kind: "appliance" });
    await call("PATCH", `/jobs/${job.id}/photos/${old.id}`, { kind: "plate" });
    expect((await photos()).filter((p) => p.kind === "plate").map((p) => p.id)).toEqual([old.id, now.id]);
  });

  it("the release form is asked for by the partner's rule, whatever the partner is called", async () => {
    const { call, one, newJob, book } = await setup();
    const { partners } = (await call("GET", "/settings")).body as { partners: { id: string; name: string; showsReleaseForm: boolean }[] };
    const asked = async (partnerId: string | undefined) => {
      const job = await newJob({ partnerId });
      const visit = await book(one, job);
      const form = (await call("GET", `/my/visits/${visit.id}`, undefined, one.cookie)).body;
      const mine = (await call("GET", `/my/jobs/${job.id}`, undefined, one.cookie)).body;
      const office = (await call("GET", `/jobs/${job.id}`)).body;
      expect([form.showsReleaseForm, mine.showsReleaseForm]).toEqual([office.partner?.showsReleaseForm ?? false, office.partner?.showsReleaseForm ?? false]);
      return form.showsReleaseForm as boolean;
    };
    for (const p of partners) expect([p.name, await asked(p.id)]).toEqual([p.name, p.showsReleaseForm]);
    expect(partners.map((p) => p.showsReleaseForm)).toContain(true);
    const smeg = partners.find((p) => p.name === "SMEG")!;
    expect([smeg.showsReleaseForm, await asked(undefined)]).toEqual([false, false]);
    await call("PATCH", `/settings/partners/${smeg.id}`, { showsReleaseForm: true });
    expect(await asked(smeg.id)).toBe(true);
  });

  it("the form for a visit has the rating plate from an earlier one", async () => {
    const { call, one, two, book, report, add } = await setup();
    const first = await book();
    const { id } = await add({ tech: one, visit: first });
    await report(first);
    const second = await book(two, undefined, "2026-11-09");
    expect((await call("GET", `/my/visits/${second.id}`, undefined, two.cookie)).body.photos).toMatchObject([{ id, kind: "plate" }]);
  });
});

describe("changing a photo", () => {
  it("the Office says what is on one that has no label, and the history shows it", async () => {
    const { call, job, add, photos, history } = await setup();
    const { id } = await add({ kind: "fault" });
    await env.DB.prepare("UPDATE photo SET kind = NULL WHERE id = ?").bind(id).run(); // as one from Bigin
    expect((await photos())[0]!.kind).toBeNull();
    const label = (kind: unknown) => call("PATCH", `/jobs/${job.id}/photos/${id}`, { kind });
    expect((await label("plate")).status).toBe(200);
    expect((await label("plate")).status).toBe(200); // twice says nothing twice
    expect((await label("release")).status).toBe(200);
    expect((await photos())[0]!.kind).toBe("release");
    expect((await history()).slice(1)).toEqual(["Owner: Photo: not labelled → Rating plate", "Owner: Photo: Rating plate → Release form"]);
    for (const kind of ["selfie", null, undefined]) expect((await label(kind)).body).toEqual({ error: "unknown_photo_kind" });
    expect((await call("PATCH", `/jobs/${job.id}/photos/missing`, { kind: "plate" })).status).toBe(404);
  });

  it("whoever added it can take it away until the report is in, or the Job is closed", async () => {
    const { call, one, job, book, report, add, photos, open, history, stored } = await setup();
    const visit = await book();
    const mine = await add({ tech: one, visit });
    const offices = await add({ kind: "fault" });
    const remove = (id: string, cookie?: string) => call("DELETE", `${cookie ? "/my" : ""}/jobs/${job.id}/photos/${id}`, undefined, cookie);

    expect((await photos()).map((p) => p.canRemove)).toEqual([true, false]);
    expect((await call("GET", `/my/jobs/${job.id}`, undefined, one.cookie)).body.photos.map((p: any) => p.canRemove)).toEqual([false, true]);
    expect((await remove(offices.id, one.cookie)).body).toEqual({ error: "photo_not_editable" });
    expect((await remove(mine.id)).body).toEqual({ error: "photo_not_editable" });
    expect((await remove(mine.id, one.cookie)).status).toBe(200);
    expect([await open(mine.id, one.cookie), (await remove(mine.id, one.cookie)).status, await stored()]).toEqual([404, 404, 1]);
    expect((await history()).at(-1)).toBe("TechOne: Photo removed: Rating plate");

    const kept = await add({ tech: one, visit });
    await report(visit);
    expect((await remove(kept.id, one.cookie)).body).toEqual({ error: "photo_not_editable" });
    await call("POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" });
    expect((await remove(offices.id)).body).toEqual({ error: "photo_not_editable" });
    expect(await photos()).toHaveLength(2);
  });
});
