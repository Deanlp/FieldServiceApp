import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

/** To-dos and assigned jobs, and which jobs they let a technician open (#49, ADR 0021). The clock starts on 2026-11-02, 10:00 in Cape Town. */

const TODAY = "2026-11-02";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0]);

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
    (await call("POST", "/jobs", { customerId: contact.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Cold", gateCode: "#4321", ...more })).body as { id: string; number: number };
  const job = await newJob();
  const ref = `AR${job.number}`;
  const add = async (body: object = {}) => (await call("POST", "/todos", { what: "Fetch the seal", who: one.id, ...body })).body as { id: string; error?: string };
  const assign = async (who: string | null, on = job) => call("PUT", `/jobs/${on.id}/assigned`, { who });
  const mine = async (tech = one) => (await call("GET", "/my/todos", undefined, tech.cookie)).body as { id: string; what: string; due: string | null; jobNumber: number | null; by: string | null; done: boolean }[];
  const tick = (id: string, done = true, tech = one) => call("PATCH", `/my/todos/${id}`, { done }, tech.cookie);
  const all = async (query = "") => (await call("GET", `/todos${query}`)).body as { open: any[]; done: any[] };
  /** What a technician can get of a job, in every way there is. */
  const canOpen = async (tech = one, on = job) => {
    const listed = (await call("GET", "/my/jobs", undefined, tech.cookie)).body.some((j: { number: number }) => j.number === on.number);
    const byNumber = (await call("GET", `/my/jobs/AR${on.number}`, undefined, tech.cookie)).status === 200;
    const byId = (await call("GET", `/my/jobs/${on.id}`, undefined, tech.cookie)).status === 200;
    expect([byNumber, byId]).toEqual([listed, listed]);
    return listed;
  };
  const history = async () => (await call("GET", `/jobs/${job.id}/timeline`)).body.map((e: { note: string | null }) => e.note) as string[];
  return { h, owner, call, one, two, job, ref, newJob, add, assign, mine, tick, all, canOpen, history };
}

describe("a to-do", () => {
  it("goes to one person, and only they see it", async () => {
    const { job, ref, one, two, add, mine, all } = await setup();
    const { id } = await add({ what: "  Fetch the seal ", due: "2026-11-05", job: ref.toLowerCase() });
    expect(await mine()).toEqual([{ id, what: "Fetch the seal", due: "2026-11-05", jobNumber: job.number, by: "Owner", done: false }]);
    expect(await mine(two)).toEqual([]);
    expect(await all()).toEqual({
      open: [{ id, what: "Fetch the seal", who: { id: one.id, name: "TechOne" }, due: "2026-11-05", jobNumber: job.number, madeBy: "Owner", doneBy: null, doneAt: null }],
      done: [],
    });
  });

  it("can't be ticked off or read by another technician, and says who ticked it off and when", async () => {
    const { h, call, one, two, add, mine, tick, all } = await setup();
    const { id } = await add();
    expect((await tick(id, true, two)).status).toBe(404);
    for (const [method, path] of [["GET", "/todos"], ["PATCH", `/todos/${id}`], ["DELETE", `/todos/${id}`], ["POST", "/todos"], ["GET", "/staff"]]) expect((await call(method!, path!, method === "GET" ? undefined : {}, one.cookie)).status).toBe(403);
    expect((await tick(id)).status).toBe(200);
    const at = h.deps.clock.now();
    h.deps.clock.advanceMinutes(5);
    expect((await tick(id)).status).toBe(200); // a second time changes nothing
    expect(await all()).toMatchObject({ open: [], done: [{ id, doneBy: "TechOne", doneAt: at }] });
    expect(await mine()).toMatchObject([{ id, done: true }]);
  });

  it("can be opened again by the technician on the same day, and later only by the Office", async () => {
    const { h, call, add, mine, tick, all } = await setup();
    const { id } = await add();
    await tick(id);
    await tick(id, false);
    expect(await mine()).toMatchObject([{ id, done: false }]);
    await tick(id);
    h.deps.clock.advanceMinutes(14 * 60 - 1); // 23:59
    expect((await tick(id, false)).status).toBe(200);
    await tick(id);
    h.deps.clock.advanceMinutes(1); // midnight
    expect(await mine()).toEqual([]);
    expect((await tick(id, false)).body).toEqual({ error: "todo_not_editable" });
    expect((await call("PATCH", `/todos/${id}`, { done: false })).status).toBe(200);
    expect([(await mine()).length, (await all()).done]).toEqual([1, []]);

    // What the Office ticked off is the Office's to open again.
    await call("PATCH", `/todos/${id}`, { done: true });
    expect(await mine()).toEqual([]);
    expect((await tick(id, false)).body).toEqual({ error: "todo_not_editable" });
    expect((await tick(id, "yes" as never)).body).toEqual({ error: "invalid_todo" });
  });

  it("comes with the overdue ones first, and the ones without a date last", async () => {
    const { h, add, mine, all } = await setup();
    for (const [what, due] of [["no date", undefined], ["later", "2026-11-20"], ["overdue", "2026-10-30"], ["today", TODAY], ["no date either", ""]]) {
      await add({ what, due });
      h.deps.clock.advanceMinutes(1);
    }
    const order = ["overdue", "today", "later", "no date", "no date either"];
    expect((await mine()).map((t) => t.what)).toEqual(order);
    expect((await all()).open.map((t) => t.what)).toEqual(order);
  });

  it("a technician can make one for themselves, that never names a job", async () => {
    const { call, one, two, job, add, all, canOpen } = await setup();
    const made = await call("POST", "/my/todos", { what: "Buy cable ties", due: TODAY, job: job.id, who: two.id }, one.cookie);
    expect(made.status).toBe(201);
    expect((await all()).open).toMatchObject([{ id: made.body.id, who: { name: "TechOne" }, madeBy: "TechOne", jobNumber: null }]);
    expect((await call("GET", "/my/todos", undefined, one.cookie)).body).toMatchObject([{ by: null, jobNumber: null }]);
    expect(await canOpen()).toBe(false);
    // Nor through a change.
    await add({ job: job.id });
    await call("PATCH", `/my/todos/${made.body.id}`, { done: false, job: job.id }, one.cookie);
    expect((await all(`?job=${job.id}`)).open).toHaveLength(1);
    expect((await call("POST", "/my/todos", { what: " " }, one.cookie)).body).toEqual({ error: "what_required" });
  });

  it("the Office can change it, give it to somebody else, tick it off and delete it", async () => {
    const { call, one, two, job, ref, newJob, add, mine, all } = await setup();
    const { id } = await add({ due: TODAY, job: job.id });
    const change = (body: object) => call("PATCH", `/todos/${id}`, body);
    await change({ what: "Fetch the hinge", who: two.id, due: null, job: null });
    expect(await mine(one)).toEqual([]);
    expect(await mine(two)).toMatchObject([{ what: "Fetch the hinge", due: null, jobNumber: null }]);
    await change({ job: ref });
    const other = await newJob();
    expect([(await all(`?job=${job.id}`)).open.length, (await all(`?job=${other.id}`)).open.length]).toEqual([1, 0]);

    // A login that is switched off keeps its to-dos until somebody gives them away, and gets no new ones.
    await call("PATCH", `/users/${two.id}`, { active: false });
    expect((await change({ what: "Still theirs", who: two.id })).status).toBe(200);
    expect((await add({ who: two.id })).error).toBe("person_required");
    expect((await call("GET", "/staff")).body).toEqual([{ id: expect.any(String), name: "Owner", role: "office" }, { id: one.id, name: "TechOne", role: "technician" }]);
    expect((await change({ who: one.id, done: true })).status).toBe(200);
    expect((await all()).done).toMatchObject([{ id, what: "Still theirs", who: { name: "TechOne" }, doneBy: "Owner" }]);
    expect((await call("DELETE", `/todos/${id}`)).status).toBe(200);
    expect(await all()).toEqual({ open: [], done: [] });
    for (const method of ["PATCH", "DELETE"]) expect((await call(method, `/todos/${id}`, {})).status).toBe(404);
  });

  it.each([
    ["what_required", { what: " " }],
    ["too_long", { what: "x".repeat(501) }],
    ["person_required", { who: "nobody" }],
    ["person_required", { who: undefined }],
    ["invalid_date", { due: "2026-02-30" }],
    ["invalid_date", { due: "tomorrow" }],
    ["job_not_found", { job: "AR999999" }],
  ])("is refused with %s when that is wrong", async (error, body) => {
    const { call, add, all } = await setup();
    expect((await add(body)).error).toBe(error);
    const { id } = await add();
    if (!("who" in body && body.who === undefined)) expect((await call("PATCH", `/todos/${id}`, body)).body).toEqual({ error });
    expect((await all()).open).toMatchObject([{ what: "Fetch the seal" }]);
  });
});

describe("a job through a to-do", () => {
  it("can be opened until it is ticked off, and again when that was a slip", async () => {
    const { h, call, one, two, job, add, tick, canOpen } = await setup();
    expect(await canOpen()).toBe(false);
    const { id } = await add({ job: job.id });
    expect([await canOpen(), await canOpen(two)]).toEqual([true, false]);
    expect((await call("GET", "/my/jobs", undefined, one.cookie)).body).toMatchObject([{ number: job.number, assigned: false, hasTodo: true, lastVisit: null }]);
    const photo = crypto.randomUUID();
    const put = (id: string) => h.callRaw("PUT", `/api/my/jobs/${job.id}/photos/${id}?kind=plate`, JPEG, { "content-type": "image/jpeg" }, one.cookie);
    expect((await put(photo)).status).toBe(201);
    const see = async () => (await h.callRaw("GET", `/api/photos/${photo}`, undefined, {}, one.cookie)).status;
    expect(await see()).toBe(200);

    await tick(id);
    expect([await canOpen(), await see(), (await put(crypto.randomUUID())).status]).toEqual([false, 404, 404]);
    await tick(id, false);
    expect(await canOpen()).toBe(true);
  });

  it("stays open to somebody with another to-do on it, or a visit", async () => {
    const { call, one, job, add, tick, canOpen } = await setup();
    const [a, b] = [await add({ job: job.id }), await add({ job: job.id })];
    await tick(a.id);
    expect(await canOpen()).toBe(true);
    await call("POST", `/jobs/${job.id}/visits`, { technicianId: one.id, date: TODAY });
    await tick(b.id);
    expect(await canOpen()).toBe(true);
  });

  it("goes along when the to-do goes to somebody else, or is about another job", async () => {
    const { call, one, two, job, newJob, add, canOpen } = await setup();
    const { id } = await add({ job: job.id });
    await call("PATCH", `/todos/${id}`, { who: two.id });
    expect([await canOpen(one), await canOpen(two)]).toEqual([false, true]);
    const other = await newJob();
    await call("PATCH", `/todos/${id}`, { job: other.id });
    expect([await canOpen(two), await canOpen(two, other)]).toEqual([false, true]);
    await call("DELETE", `/todos/${id}`);
    expect(await canOpen(two, other)).toBe(false);
  });
});

describe("an assigned job", () => {
  it("shows in My jobs, first, and is gone when it goes to somebody else", async () => {
    const { call, one, two, job, newJob, assign, canOpen, history } = await setup();
    const visited = await newJob();
    await call("POST", `/jobs/${visited.id}/visits`, { technicianId: one.id, date: TODAY });
    expect((await assign(one.id)).body.assignedTo).toEqual({ id: one.id, name: "TechOne" });
    const jobs = (await call("GET", "/my/jobs", undefined, one.cookie)).body;
    expect(jobs.map((j: any) => [j.number, j.assigned, j.lastVisit])).toEqual([[job.number, true, null], [visited.number, false, TODAY]]);
    expect((await call("GET", `/my/jobs/${job.id}`, undefined, one.cookie)).body).toMatchObject({ gateCode: "#4321", visits: [] });

    await assign(two.id);
    expect([await canOpen(one), await canOpen(two)]).toEqual([false, true]);
    await assign(two.id); // twice says nothing twice
    await assign(null);
    expect(await canOpen(two)).toBe(false);
    expect((await call("GET", `/jobs/${job.id}`)).body.assignedTo).toBeNull();
    expect((await history()).slice(1)).toEqual(["Assigned to: nobody → TechOne", "Assigned to: TechOne → TechTwo", "Assigned to: TechTwo → nobody"]);
  });

  it("is theirs only while it is open, and a photo that comes in late still counts", async () => {
    const { h, call, one, job, assign, canOpen } = await setup();
    await assign(one.id);
    await call("POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" });
    expect(await canOpen()).toBe(false);
    const put = await h.callRaw("PUT", `/api/my/jobs/${job.id}/photos/${crypto.randomUUID()}?kind=fault`, JPEG, { "content-type": "image/jpeg" }, one.cookie);
    expect(put.status).toBe(201);
    expect((await assign(null)).body).toEqual({ error: "job_not_open" });
    await call("POST", `/jobs/${job.id}/transition`, { to: "In progress", note: "It broke again" });
    expect(await canOpen()).toBe(true);
  });

  it("can go to anybody who can sign in, and to nobody else", async () => {
    const { call, two, assign } = await setup();
    const owner = (await call("GET", "/me")).body.id;
    expect((await assign(owner)).body.assignedTo.name).toBe("Owner");
    await call("PATCH", `/users/${two.id}`, { active: false });
    for (const who of [two.id, "nobody", undefined, ""]) expect((await assign(who as string)).body).toEqual({ error: "person_required" });
    expect((await call("PUT", "/jobs/missing/assigned", { who: null })).status).toBe(404);
  });
});
