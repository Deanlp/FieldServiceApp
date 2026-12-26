import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

const TODAY = "2026-11-02";
const DAY = "2026-12-03";
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0]);

async function setup() {
  const h = harness();
  const cookie = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, as = cookie) => h.call(method, `/api${path}`, body, as);
  const tech = async (name: string) => (await call("POST", "/users", { name, email: `${name.toLowerCase()}@example.co.za`, role: "technician" })).body as { id: string; name: string };
  const customer = (await call("POST", "/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = async (more: Record<string, unknown> = {}) =>
    (
      await call("POST", "/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        warranty: false,
        feeBeforeVisit: false,
        appliance: { type: "Oven" },
        reportedFault: "Not heating",
        ...more,
      })
    ).body;
  const book = (job: { id: string }, technician: { id: string }, date = DAY, more: object = {}) => call("POST", `/jobs/${job.id}/visits`, { technicianId: technician.id, date, ...more });
  /** The Visit that a booking answers with. */
  const booked = async (...args: Parameters<typeof book>) => (await book(...args)).body as { id: string };
  const plan = async (from = DAY, to = from) => (await call("GET", `/schedule?from=${from}&to=${to}`)).body;
  /** The Jobs in a Technician's day, in the order they'll drive. */
  const stops = async (technician: { id: string }, date = DAY) =>
    ((await plan(date)).visits as { technicianId: string; jobNumber: number }[]).filter((v) => v.technicianId === technician.id).map((v) => v.jobNumber);
  const statusOf = async (job: { id: string }) => (await call("GET", `/jobs/${job.id}`)).body.status;
  const visitNotes = async (job: { id: string }) =>
    ((await call("GET", `/jobs/${job.id}/timeline`)).body as { kind: string; note: string }[]).filter((e) => e.kind === "visit").map((e) => e.note);
  const signIn = (technician: { name: string }) => h.signIn(`${technician.name.toLowerCase()}@example.co.za`);
  return { h, call, tech, newJob, book, booked, plan, stops, statusOf, visitNotes, signIn };
}
type Setup = Awaited<ReturnType<typeof setup>>;

/** A day with three stops for one Technician. */
async function threeStops() {
  const t: Setup = await setup();
  const one = await t.tech("TechOne");
  const jobs = [await t.newJob(), await t.newJob(), await t.newJob()];
  const visits = [await t.booked(jobs[0], one), await t.booked(jobs[1], one), await t.booked(jobs[2], one)];
  const [a, b, c] = jobs.map((j) => j.number as number);
  const move = (i: number, to: string) => t.call("POST", `/visits/${visits[i]!.id}/move`, { to });
  return { ...t, one, jobs, visits, a: a!, b: b!, c: c!, move };
}

describe("booking a Visit", () => {
  it("puts it at the end of a Technician's day, with no time, and moves the Job to In progress", async () => {
    const { book, tech, newJob, stops, statusOf } = await setup();
    const one = await tech("TechOne");
    const [first, second] = [await newJob(), await newJob()];

    const res = await book(first, one);
    await book(second, one);

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({ jobId: first.id, technician: { id: one.id, name: "TechOne" }, date: DAY, status: "Planned" });
    expect(JSON.stringify(res.body)).not.toMatch(/time|duration/i);
    expect(await stops(one)).toEqual([first.number, second.number]);
    expect(await statusOf(first)).toBe("In progress");
  });

  it("asks first when the client hasn't paid the fee, and then books it anyway", async () => {
    const { call, tech, newJob, book } = await setup();
    const one = await tech("TechOne");
    const [paid, unpaid] = [await newJob({ feeBeforeVisit: true }), await newJob({ feeBeforeVisit: true })];

    expect((await book(paid, one)).body).toEqual({ error: "fee_not_paid" });
    await call("POST", `/jobs/${paid.id}/step`, { step: "feePaid" });
    expect((await book(paid, one)).status).toBe(201);
    expect((await book(unpaid, one, DAY, { withoutFee: true })).status).toBe(201);
    expect((await call("GET", `/jobs/${unpaid.id}`)).body).toMatchObject({ status: "In progress", labels: [], feePaidAt: null });
  });

  it("refuses a second Visit while one is still planned, and takes the return Visit once that one is done", async () => {
    const { call, tech, newJob, book, booked, statusOf, signIn } = await setup();
    const one = await tech("TechOne");
    const job = await newJob();
    const first = await booked(job, one, TODAY);

    const second = await book(job, one);
    expect([second.status, second.body]).toEqual([409, { error: "visit_already_planned" }]);

    await call("POST", `/my/visits/${first.id}/close-out`, { result: "Finished", workNotes: "Needs an element" }, await signIn(one));
    await call("POST", `/jobs/${job.id}/transition`, { to: "Waiting for parts" });
    expect((await book(job, one)).status).toBe(201);
    expect(await statusOf(job)).toBe("In progress");
    const visits = (await call("GET", `/jobs/${job.id}/visits`)).body as { date: string; status: string }[];
    expect(visits.map((v) => [v.date, v.status])).toEqual([[TODAY, "Done"], [DAY, "Planned"]]);
  });

  it("keeps every stop when two people add to the same day at once, and one Visit when they both take the same Job", async () => {
    const { tech, newJob, book, stops } = await setup();
    const one = await tech("TechOne");
    const jobs = [];
    for (let i = 0; i < 6; i++) jobs.push(await newJob());

    const answers = await Promise.all([...jobs, jobs[0]].map((job) => book(job, one)));

    expect(answers.map((r) => r.status).sort()).toEqual([201, 201, 201, 201, 201, 201, 409]);
    expect((await stops(one)).sort()).toEqual(jobs.map((j) => j.number).sort());
    const { results } = await env.DB.prepare("SELECT position FROM visit ORDER BY position").all<{ position: number }>();
    expect(results.map((r) => r.position)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it.each([
    ["no Technician", { technicianId: undefined }, "technician_required"],
    ["an Office user as Technician", { technicianId: "OWNER" }, "technician_required"],
    ["a day that doesn't exist", { date: "2026-02-30" }, "invalid_date"],
    ["no day", { date: undefined }, "invalid_date"],
  ])("refuses a Visit with %s", async (_n, overrides, error) => {
    const { call, tech, newJob } = await setup();
    const one = await tech("TechOne");
    const body = { technicianId: one.id, date: DAY, ...overrides };
    if (body.technicianId === "OWNER") body.technicianId = (await call("GET", "/me")).body.id;

    const res = await call("POST", `/jobs/${(await newJob()).id}/visits`, body);

    expect([res.status, res.body.error]).toEqual([400, error]);
  });

  it("refuses Visits on a closed Job", async () => {
    const { call, tech, newJob, book } = await setup();
    const job = await newJob();
    await call("POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Cancelled" });
    expect((await book(job, await tech("TechOne"))).body.error).toBe("job_not_open");
  });
});

describe("the driving order", () => {
  it("moves a stop up and down, and the Technician sees the same order", async () => {
    const { call, one, a, b, c, move, stops, signIn } = await threeStops();

    await move(2, "earlier");
    expect(await stops(one)).toEqual([a, c, b]);
    await move(0, "later");
    expect(await stops(one)).toEqual([c, a, b]);
    const theirs = (await call("GET", `/my/visits?date=${DAY}`, undefined, await signIn(one))).body as { jobNumber: number }[];
    expect(theirs.map((v) => v.jobNumber)).toEqual([c, a, b]);
  });

  it("leaves the first one first and the last one last, and refuses anything else", async () => {
    const { call, one, a, b, c, move, stops } = await threeStops();
    await move(0, "earlier");
    await move(2, "later");
    expect(await stops(one)).toEqual([a, b, c]);
    expect((await move(0, "sideways")).body.error).toBe("unknown_move");
    expect((await call("POST", "/visits/missing/move", { to: "later" })).status).toBe(404);
  });

  it("loses no stop when several people move, add and take off at once", async () => {
    const { call, one, jobs, visits, a, b, move, stops, newJob, book } = await threeStops();
    const extra = await newJob();

    await Promise.all([move(0, "later"), move(1, "later"), move(1, "earlier"), book(extra, one), call("DELETE", `/visits/${visits[2]!.id}`)]);

    expect((await stops(one)).sort()).toEqual([a, b, extra.number].sort());
    const { results } = await env.DB.prepare("SELECT DISTINCT position FROM visit").all();
    expect(results).toHaveLength(3);
    expect(jobs).toHaveLength(3);
  });

  it("still works on a day whose stops all had the same place", async () => {
    const { one, a, b, c, move, stops } = await threeStops();
    await env.DB.prepare("UPDATE visit SET position = 0, created_at = created_at + CASE job_id WHEN (SELECT id FROM job WHERE number = ?1) THEN 1 WHEN (SELECT id FROM job WHERE number = ?2) THEN 2 ELSE 3 END").bind(a, b).run();
    await move(2, "earlier");
    expect(await stops(one)).toEqual([a, c, b]);
  });
});

describe("another day or Technician", () => {
  it("puts the stop at the end there, and says so in the Job's history", async () => {
    const { call, tech, newJob, booked, one, a, b, c, visits, jobs, stops, visitNotes, statusOf } = await threeStops();
    const two = await tech("TechTwo");
    const theirs = await newJob();
    await booked(theirs, two, "2026-12-04");

    const res = await call("PATCH", `/visits/${visits[0]!.id}`, { technicianId: two.id, date: "2026-12-04" });

    expect(res.body).toMatchObject({ id: visits[0]!.id, technician: { name: "TechTwo" }, date: "2026-12-04", status: "Planned" });
    expect(await stops(one)).toEqual([b, c]);
    expect(await stops(two, "2026-12-04")).toEqual([theirs.number, a]);
    expect(await statusOf(jobs[0])).toBe("In progress");
    expect(await visitNotes(jobs[0])).toEqual(["Visit booked: Thu 3 Dec with TechOne", "Visit moved: Thu 3 Dec with TechOne → Fri 4 Dec with TechTwo"]);
  });

  it("changes nothing when it stays where it is, and answers 404 for an unknown Visit", async () => {
    const { call, one, a, b, c, visits, jobs, stops, visitNotes } = await threeStops();
    expect((await call("PATCH", `/visits/${visits[0]!.id}`, { technicianId: one.id, date: DAY })).status).toBe(200);
    expect(await stops(one)).toEqual([a, b, c]);
    expect(await visitNotes(jobs[0])).toHaveLength(1);
    expect((await call("PATCH", "/visits/missing", { date: DAY })).status).toBe(404);
  });
});

describe("taking a stop off the day", () => {
  it("sends the Job back to To book, and it can be booked again", async () => {
    const { call, one, jobs, visits, a, b, c, stops, statusOf, visitNotes, book } = await threeStops();

    expect((await call("DELETE", `/visits/${visits[1]!.id}`)).status).toBe(200);

    expect(await stops(one)).toEqual([a, c]);
    expect(await statusOf(jobs[1])).toBe("To book");
    expect(await visitNotes(jobs[1])).toEqual(["Visit booked: Thu 3 Dec with TechOne", "Visit taken off: Thu 3 Dec with TechOne"]);
    expect((await call("DELETE", `/visits/${visits[1]!.id}`)).status).toBe(404);
    await book(jobs[1], one);
    expect(await stops(one)).toEqual([a, c, b]);
  });

  it("leaves a Job alone that is in the workshop or waits for parts", async () => {
    const { call, jobs, visits, statusOf } = await threeStops();
    await call("POST", `/jobs/${jobs[0].id}/step`, { step: "takenToWorkshop" });
    await call("POST", `/jobs/${jobs[1].id}/transition`, { to: "Waiting for parts" });
    for (const v of visits) await call("DELETE", `/visits/${v.id}`);
    expect([await statusOf(jobs[0]), await statusOf(jobs[1]), await statusOf(jobs[2])]).toEqual(["In progress", "Waiting for parts", "To book"]);
  });

  it("refuses when photos were already added on site, so none get lost", async () => {
    const { h, call, tech, newJob, booked, statusOf, signIn } = await setup();
    const one = await tech("TechOne");
    const job = await newJob();
    const visit = await booked(job, one, TODAY);
    await h.callRaw("PUT", `/api/my/jobs/${job.id}/photos/${crypto.randomUUID()}?kind=fault&visit=${visit.id}`, JPEG, { "content-type": "image/jpeg" }, await signIn(one));

    const res = await call("DELETE", `/visits/${visit.id}`);

    expect([res.status, res.body]).toEqual([409, { error: "visit_started" }]);
    expect(await statusOf(job)).toBe("In progress");
  });
});

describe("a Job that nobody has to drive to any more", () => {
  it.each([
    ["is closed", { to: "Closed", reason: "Cancelled" }],
    ["goes back to To book by hand", { to: "To book" }],
  ])("that %s comes off the day", async (_n, body) => {
    const { call, one, jobs, b, c, stops, visitNotes } = await threeStops();
    await call("POST", `/jobs/${jobs[0].id}/transition`, body);
    expect(await stops(one)).toEqual([b, c]);
    expect((await visitNotes(jobs[0])).at(-1)).toBe("Visit taken off: Thu 3 Dec with TechOne");
  });

  it("keeps a Visit of today, because its report may still come in", async () => {
    const { call, tech, newJob, booked, stops } = await setup();
    const one = await tech("TechOne");
    const job = await newJob();
    await booked(job, one, TODAY);
    await call("POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" });
    expect(await stops(one, TODAY)).toEqual([job.number]);
  });

  it("stays In progress when its parts arrive while a Visit is planned", async () => {
    const { call, jobs, statusOf } = await threeStops();
    await call("POST", `/jobs/${jobs[0].id}/transition`, { to: "Waiting for approval" });
    await call("POST", `/jobs/${jobs[0].id}/step`, { step: "approved", partsToOrder: false });
    expect(await statusOf(jobs[0])).toBe("In progress");
  });
});

describe("the planner", () => {
  it("shows each active Technician's stops from one day to another, and marks return Visits", async () => {
    const { call, tech, newJob, booked, plan, signIn } = await setup();
    const [one, two] = [await tech("TechOne"), await tech("TechTwo")];
    const [job, other, later] = [await newJob(), await newJob(), await newJob()];
    const first = await booked(job, one, TODAY);
    await call("POST", `/my/visits/${first.id}/close-out`, { result: "Finished", workNotes: "Needs an element" }, await signIn(one));
    await booked(job, one, "2026-11-05");
    await booked(other, two, "2026-11-05");
    await booked(later, two, "2026-11-12");

    const { technicians, visits } = await plan(TODAY, "2026-11-08");

    expect(technicians).toEqual([{ id: one.id, name: "TechOne", canBePlanned: true }, { id: two.id, name: "TechTwo", canBePlanned: true }]);
    expect(visits.sort((a: any, b: any) => a.date.localeCompare(b.date) || a.jobNumber - b.jobNumber)).toEqual([
      expect.objectContaining({ id: first.id, date: TODAY, status: "Done", isReturn: false }),
      {
        id: expect.any(String), technicianId: one.id, date: "2026-11-05", status: "Planned", isReturn: true, fromBigin: false,
        jobId: job.id, jobNumber: job.number, customerName: "Nandi Example", address: { line: "14 Kettle Lane", suburb: "Milkwood" }, appliance: { type: "Oven", brand: null },
      },
      expect.objectContaining({ technicianId: two.id, date: "2026-11-05", jobNumber: other.number, isReturn: false }),
    ]);
  });

  it("lists the Jobs to book, those that wait for the fee last, and none that is closed or on a day", async () => {
    const { call, tech, newJob, book, plan } = await setup();
    const one = await tech("TechOne");
    const fee = await newJob({ feeBeforeVisit: true });
    const [ready, planned, closed, paid] = [await newJob(), await newJob(), await newJob(), await newJob({ feeBeforeVisit: true })];
    await book(planned, one);
    await call("POST", `/jobs/${closed.id}/transition`, { to: "Closed", reason: "Cancelled" });
    await call("POST", `/jobs/${paid.id}/step`, { step: "feePaid" });

    const { toBook } = await plan();

    expect(toBook.map((j: any) => [j.jobNumber, j.labels, j.isReturn, j.planned])).toEqual([
      [ready.number, [], false, null],
      [paid.number, [], false, null],
      [fee.number, ["Waiting for fee"], false, null],
    ]);
  });

  it("says when a Job to book still has an old Visit without a report", async () => {
    const { call, tech, newJob, book, plan } = await setup();
    const one = await tech("TechOne");
    const job = await newJob();
    await book(job, one, TODAY);
    await call("POST", `/jobs/${job.id}/transition`, { to: "To book" });
    expect((await plan()).toBook).toMatchObject([{ jobNumber: job.number, planned: { date: TODAY, technician: "TechOne" } }]);
  });

  it("is for the Office only", async () => {
    const { call, visits, one, signIn } = await threeStops();
    const cookie = await signIn(one);
    expect((await call("GET", `/schedule?from=${DAY}&to=${DAY}`, undefined, cookie)).status).toBe(403);
    expect((await call("POST", `/visits/${visits[0]!.id}/move`, { to: "later" }, cookie)).status).toBe(403);
    expect((await call("DELETE", `/visits/${visits[0]!.id}`, undefined, cookie)).status).toBe(403);
  });
});
