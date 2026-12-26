import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const get = async (path: string) => (await call("GET", path)).body;
  const tech = (await call("POST", "/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
  const techCookie = await h.signIn("techone@example.co.za");
  const customer = (await call("POST", "/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = async () =>
    (await call("POST", "/jobs", { customerId: customer.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Not heating" })).body;
  const visit = async (jobId: string, date: string, body?: Record<string, unknown>) => {
    const v = (await call("POST", `/jobs/${jobId}/visits`, { technicianId: tech.id, date })).body;
    if (body) await call("POST", `/my/visits/${v.id}/close-out`, { workNotes: "Looked at it", ...body }, techCookie);
    return v;
  };
  /** A Job whose Technician listed these parts, in To check. */
  const withParts = async (...names: string[]) => {
    const job = await newJob();
    await visit(job.id, "2026-11-02", { result: "Parts needed", partsNeeded: names.map((description, i) => ({ partNumber: `00${i}`, description })) });
    return job;
  };
  const parts = async (jobId: string) => (await get(`/jobs/${jobId}/parts`)) as { id: string; status: string; description: string; wrong: number; wrongNote: string | null }[];
  const named = async (jobId: string, name: string) => (await parts(jobId)).find((p) => p.description === name)!;
  const see = async (jobId: string) => ({ job: (await get(`/jobs/${jobId}`)).status, parts: (await parts(jobId)).map((p) => p.status) });
  /** Moves the named part, or all that stand at `from`. */
  const move = async (jobId: string, from: string, to: string, name?: string, more = {}) =>
    call("POST", `/jobs/${jobId}/parts/move`, { from, to, ...(name && { parts: [(await named(jobId, name)).id] }), ...more });
  const notes = async (jobId: string) => ((await get(`/jobs/${jobId}/timeline`)) as { note: string | null }[]).map((e) => e.note);
  return { h, call, get, tech, techCookie, newJob, visit, withParts, parts, named, see, move, notes };
}

describe("a part from needed to fitted", () => {
  it("goes one step at a time, takes the job along, and keeps who and when", async () => {
    const { h, call, withParts, visit, parts, see, move, notes, techCookie } = await setup();
    const job = await withParts("Element");
    expect(await see(job.id)).toEqual({ job: "To check", parts: ["Needed"] });

    for (const [from, to, where] of [["Needed", "Quoted", "Waiting for approval"], ["Quoted", "Approved", "Waiting for parts"], ["Approved", "Ordered", "Waiting for parts"], ["Ordered", "Arrived", "To book"]] as const) {
      h.deps.clock.advanceMinutes(60);
      const res = await move(job.id, from, to, undefined, to === "Ordered" ? { supplier: "Demo Supplies", orderNumber: "PO-000", expectedDate: "2026-11-06" } : {});
      expect([res.status, res.body.jobStatus]).toEqual([200, where]);
      expect(await see(job.id)).toEqual({ job: where, parts: [to] });
    }
    expect((await parts(job.id))[0]).toMatchObject({ supplier: "Demo Supplies", orderNumber: "PO-000", expectedDate: "2026-11-06", late: false, since: Date.parse("2026-11-02T12:00:00Z") });

    await visit(job.id, "2026-11-09", { result: "Finished" });
    expect(await see(job.id)).toEqual({ job: "To check", parts: ["Fitted"] });
    const { results } = await env.DB.prepare("SELECT e.status, u.name, e.at, e.visit_id IS NOT NULL AS on_visit FROM part_event e JOIN app_user u ON u.id = e.by_user ORDER BY e.rowid").all<any>();
    expect(results.map((e) => [e.status, e.name, e.on_visit])).toEqual([["Needed", "TechOne", 1], ["Quoted", "Owner", 0], ["Approved", "Owner", 0], ["Ordered", "Owner", 0], ["Arrived", "Owner", 0], ["Fitted", "TechOne", 1]]);
    expect(new Set(results.map((e) => e.at)).size).toBeGreaterThan(4);
    expect(await notes(job.id)).toEqual(expect.arrayContaining(["Parts quoted: 1 × 000 Element", "Parts ordered: 1 × 000 Element (from Demo Supplies, order PO-000, expected Fri 6 Nov)", "Parts arrived: 1 × 000 Element", "All parts are in"]));
    expect((await call("GET", "/parts", undefined, techCookie)).status).toBe(403);
  });

  it("moves all parts of a job together, and only that job's", async () => {
    const { withParts, see, move } = await setup();
    const [job, other] = [await withParts("Element", "Seal"), await withParts("Pump")];
    await move(job.id, "Needed", "Quoted");
    expect(await see(job.id)).toEqual({ job: "Waiting for approval", parts: ["Quoted", "Quoted"] });
    expect(await see(other.id)).toEqual({ job: "To check", parts: ["Needed"] });
  });

  it("skips the quote when nobody has to agree", async () => {
    const { withParts, see, move } = await setup();
    const job = await withParts("Element", "Seal");
    await move(job.id, "Needed", "Ordered");
    expect(await see(job.id)).toEqual({ job: "Waiting for parts", parts: ["Ordered", "Ordered"] });
  });

  it("the job waits for the part that is furthest behind", async () => {
    const { withParts, see, move, get } = await setup();
    const job = await withParts("Element", "Seal");
    await move(job.id, "Needed", "Ordered", "Element");
    expect((await see(job.id)).job).toBe("To check");
    await move(job.id, "Needed", "Ordered", "Seal");
    await move(job.id, "Ordered", "Arrived", "Element");
    expect((await see(job.id)).job).toBe("Waiting for parts");
    expect((await get(`/jobs/${job.id}`)).next).toBe("1 of 2 parts are here");
    await move(job.id, "Ordered", "Arrived", "Seal");
    expect(await get(`/jobs/${job.id}`)).toMatchObject({ status: "To book", partsIn: true, next: "All parts are here, book the return visit" });
    expect((await get(`/jobs/${job.id}/messages`)).suggested).toBe("parts-arrived");
  });

  it("goes on in the workshop when the appliance is there, and leaves a planned visit alone", async () => {
    const { call, newJob, visit, see, move } = await setup();
    const job = await newJob();
    await visit(job.id, "2026-11-02", { result: "Taken to the workshop" });
    await call("POST", `/jobs/${job.id}/parts`, { description: "Board" });
    await move(job.id, "Needed", "Ordered");
    expect((await see(job.id)).job).toBe("Waiting for parts");
    await move(job.id, "Ordered", "Arrived");
    expect((await see(job.id)).job).toBe("In progress");

    const planned = await newJob();
    await visit(planned.id, "2026-11-20");
    await call("POST", `/jobs/${planned.id}/parts`, { description: "Board" });
    await move(planned.id, "Needed", "Ordered");
    expect((await see(planned.id)).job).toBe("In progress");
  });

  it("goes back a step, and the job with it", async () => {
    const { withParts, see, move, notes } = await setup();
    const job = await withParts("Element");
    for (const [from, to] of [["Needed", "Quoted"], ["Quoted", "Approved"], ["Approved", "Ordered"], ["Ordered", "Arrived"]] as const) await move(job.id, from, to);
    for (const [from, to, where] of [["Arrived", "Ordered", "Waiting for parts"], ["Ordered", "Approved", "Waiting for parts"], ["Approved", "Quoted", "Waiting for approval"], ["Quoted", "Needed", "To check"]] as const) {
      expect((await move(job.id, from, to)).body.jobStatus).toBe(where);
      expect((await see(job.id)).parts).toEqual([to]);
    }
    expect(await notes(job.id)).toContain("Parts back to quoted: 1 × 000 Element");
  });

  it("refuses a step that makes no sense, and one that somebody else already took", async () => {
    const { call, withParts, move, see } = await setup();
    const job = await withParts("Element");
    for (const [from, to] of [["Needed", "Fitted"], ["Ordered", "Needed"], ["Needed", "Needed"], ["Lost", "Ordered"], ["Fitted", "Arrived"]]) {
      expect([from, to, (await move(job.id, from!, to!)).body.error]).toEqual([from, to, "move_not_allowed"]);
    }
    await move(job.id, "Needed", "Quoted");
    const again = await move(job.id, "Needed", "Quoted", "Element");
    expect([again.status, again.body.error]).toEqual([409, "part_moved"]);
    for (const [more, error] of [[{ expectedDate: "2026-02-30" }, "invalid_expected_date"], [{ supplier: "x".repeat(101) }, "too_long"]] as const) expect((await move(job.id, "Quoted", "Ordered", undefined, more)).body.error).toBe(error);
    expect((await see(job.id)).parts).toEqual(["Quoted"]);
    expect((await call("POST", "/jobs/missing/parts/move", { from: "Needed", to: "Quoted" })).status).toBe(404);
    await call("POST", `/jobs/${job.id}/transition`, { to: "Closed", reason: "Client declined" });
    expect((await move(job.id, "Quoted", "Approved")).body.error).toBe("job_not_open");
  });

  it("follows what the office says about the quote on the job", async () => {
    const { call, withParts, see } = await setup();
    const job = await withParts("Element", "Seal");
    await call("POST", `/jobs/${job.id}/step`, { step: "quoteSent" });
    expect(await see(job.id)).toEqual({ job: "Waiting for approval", parts: ["Quoted", "Quoted"] });
    expect((await call("POST", `/jobs/${job.id}/step`, { step: "approved" })).body.next).toBe("Order the parts");
    expect(await see(job.id)).toEqual({ job: "Waiting for parts", parts: ["Approved", "Approved"] });
  });
});

describe("the wrong part", () => {
  it.each([["before the visit is booked", false], ["once it is booked", true]])("%s is needed again, with a note and how often", async (_when, booked) => {
    const { call, withParts, visit, named, move, see, notes, get } = await setup();
    const job = await withParts("Element", "Seal");
    await move(job.id, "Needed", "Ordered");
    await move(job.id, "Ordered", "Arrived");
    if (booked) await visit(job.id, "2026-11-20");

    const { id } = await named(job.id, "Element");
    const res = await call("POST", `/parts/${id}/wrong`, { note: " Board for the older model " });

    expect(res.body).toMatchObject({ part: { status: "Needed", wrong: 1, wrongNote: "Board for the older model" }, jobStatus: booked ? "In progress" : "Waiting for parts" });
    expect((await see(job.id)).parts).toEqual(["Needed", "Arrived"]);
    expect(await notes(job.id)).toContain("Wrong part: 1 × 000 Element. Board for the older model");
    expect((await get("/parts?status=Needed")).parts).toEqual([expect.objectContaining({ id, wrong: 1, wrongNote: "Board for the older model" })]);
    expect((await call("POST", `/parts/${id}/wrong`, {})).body.error).toBe("part_moved");

    await move(job.id, "Needed", "Arrived", "Element");
    await call("POST", `/parts/${id}/wrong`, {});
    expect(await named(job.id, "Element")).toMatchObject({ wrong: 2, wrongNote: null });
    await call("PATCH", `/parts/${id}`, { wrongNote: "The plug is on the other side" });
    expect(await named(job.id, "Element")).toMatchObject({ wrong: 2, wrongNote: "The plug is on the other side" });
  });
});

describe("listing and changing parts", () => {
  it("lets the office add one, change it, and take off a mistake", async () => {
    const { call, newJob, parts, notes, move } = await setup();
    const job = await newJob();
    const [part] = (await call("POST", `/jobs/${job.id}/parts`, { description: "Door seal", quantity: 2 })).body;
    expect(part).toMatchObject({ status: "Needed", description: "Door seal", partNumber: "", quantity: 2, wrong: 0 });
    await move(job.id, "Needed", "Ordered");

    const changed = await call("PATCH", `/parts/${part.id}`, { partNumber: "DS-1", supplier: "Demo Supplies", expectedDate: "2026-11-13" });
    expect(changed.body).toMatchObject({ partNumber: "DS-1", description: "Door seal", quantity: 2, supplier: "Demo Supplies", expectedDate: "2026-11-13", status: "Ordered" });
    expect(await notes(job.id)).toContain("Part changed: 2 × Door seal\nPart: 2 × Door seal → 2 × DS-1 Door seal\nSupplier: not set → Demo Supplies\nExpected: not set → Fri 13 Nov");
    const before = (await notes(job.id)).length;
    await call("PATCH", `/parts/${part.id}`, { partNumber: "DS-1" });
    expect(await notes(job.id)).toHaveLength(before);
    for (const [body, error] of [[{ description: " " }, "invalid_part"], [{ quantity: 0 }, "invalid_part"], [{ expectedDate: "soon" }, "invalid_expected_date"]] as const) expect((await call("PATCH", `/parts/${part.id}`, body)).body.error).toBe(error);

    expect((await call("DELETE", `/parts/${part.id}`)).status).toBe(200);
    expect(await parts(job.id)).toEqual([]);
    expect((await call("PATCH", `/parts/${part.id}`, {})).status).toBe(404);
  });

  it("keeps a part that is in a report", async () => {
    const { call, withParts, named, parts } = await setup();
    const job = await withParts("Element");
    const res = await call("DELETE", `/parts/${(await named(job.id, "Element")).id}`);
    expect([res.status, res.body.error]).toEqual([409, "part_in_report"]);
    expect(await parts(job.id)).toHaveLength(1);
  });

  it("goes on when the part that was missing is taken off", async () => {
    const { call, withParts, newJob, visit, move, see } = await setup();
    const job = await withParts("Element");
    await move(job.id, "Needed", "Ordered");
    const added = (await call("POST", `/jobs/${job.id}/parts`, { description: "Seal" })).body[1];
    await move(job.id, "Ordered", "Arrived");
    expect((await see(job.id)).job).toBe("Waiting for parts");
    await call("DELETE", `/parts/${added.id}`);
    expect((await see(job.id)).job).toBe("To book");

    const other = await newJob();
    await visit(other.id, "2026-11-02", { result: "Parts needed", partsNeeded: [{ description: "Belt" }] });
    const second = (await call("POST", `/jobs/${other.id}/parts`, { description: "Pump" })).body[1];
    await move(other.id, "Needed", "Ordered", "Belt");
    expect((await see(other.id)).job).toBe("To check");
    await call("DELETE", `/parts/${second.id}`);
    expect((await see(other.id)).job).toBe("Waiting for parts");
  });
});

describe("the list of all parts", () => {
  it("has every open part, late ones first, with a count for each step", async () => {
    const { h, call, withParts, move, get } = await setup();
    const [late, due, needed, closed] = [await withParts("Pump"), await withParts("Belt"), await withParts("Seal", "Hinge"), await withParts("Knob")];
    await move(due.id, "Needed", "Ordered", undefined, { expectedDate: "2026-11-10" });
    await move(late.id, "Needed", "Ordered", undefined, { expectedDate: "2026-11-02", supplier: "Spares Co" });
    await move(needed.id, "Needed", "Quoted", "Seal");
    await call("POST", `/jobs/${closed.id}/transition`, { to: "Closed", reason: "Client declined" });
    h.deps.clock.advanceMinutes(24 * 60);

    const all = await get("/parts");
    expect(all.counts).toEqual({ Needed: 1, Quoted: 1, Approved: 0, Ordered: 2, Arrived: 0 });
    expect(all.parts.map((p: any) => [p.description, p.status, p.late])).toEqual([["Pump", "Ordered", true], ["Hinge", "Needed", false], ["Seal", "Quoted", false], ["Belt", "Ordered", false]]);
    expect(all.parts[0]).toMatchObject({ jobId: late.id, jobNumber: late.number, customerName: "Nandi Example", supplier: "Spares Co", together: 1, fromBigin: false });
    expect(all.more).toBe(false);
    expect((await get("/parts?status=Ordered")).parts.map((p: any) => p.description)).toEqual(["Pump", "Belt"]);
    expect((await call("GET", "/parts?status=Fitted")).status).toBe(400);
  });

  it("answers in under half a second with 2,000 parts, a page at a time", async () => {
    const { newJob, get } = await setup();
    const job = await newJob();
    await env.DB.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
       INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity) SELECT 'p' || i, 'happy-appliances', ?, CASE i % 3 WHEN 0 THEN 'Needed' WHEN 1 THEN 'Ordered' ELSE 'Arrived' END, '', 'Part ' || i, 1 FROM n`,
    ).bind(job.id).run();
    await env.DB.prepare("INSERT INTO part_event (id, business_id, part_id, at, by_user, status) SELECT 'e' || id, business_id, id, 0, (SELECT id FROM app_user LIMIT 1), status FROM part").run();
    const start = performance.now();
    const first = await get("/parts");
    expect(performance.now() - start).toBeLessThan(500);
    expect([first.parts.length, first.more, first.counts.Needed + first.counts.Ordered + first.counts.Arrived]).toEqual([50, true, 2000]);
    expect((await get("/parts?page=2")).parts[0].id).not.toBe(first.parts[0].id);
    const last = await get("/parts?page=40");
    expect([last.parts.length, last.more]).toEqual([50, false]);
  });
});
