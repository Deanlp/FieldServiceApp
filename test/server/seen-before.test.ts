import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { serialKey } from "../../src/domain/serial-number";
import { harness } from "../support/auth";

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const raw = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const call = async (method: string, path: string, body?: unknown, cookie = owner) => {
    const res = await raw(method, path, body, cookie);
    if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const addTech = async (name: string) => {
    const user = await call("POST", "/users", { name, email: `${name.toLowerCase()}@example.co.za`, role: "technician" });
    return { id: user.id as string, cookie: await h.signIn(`${name.toLowerCase()}@example.co.za`) };
  };
  const one = await addTech("TechOne");
  const two = await addTech("TechTwo");
  const contact = async (name: string, phone: string, line: string) => (await call("POST", "/contacts", { kind: "person", name, phones: [phone], addresses: [{ line, suburb: "Milkwood" }] })).contact;
  const nandi = await contact("Nandi Example", "082 123 4567", "14 Kettle Lane");
  const peter = await contact("Peter Sample", "083 555 0122", "31 Protea Close");
  const newJob = (customer: { id: string }, serialNumber: string | null, more = {}) =>
    call("POST", "/jobs", { customerId: customer.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, feeBeforeVisit: false, appliance: { type: "Oven", brand: "SMEG", model: "OV-DEMO60", serialNumber }, reportedFault: "Not heating", ...more });
  const visit = async (job: { id: string }, tech: { id: string; cookie: string }, date: string, report?: object) => {
    const v = await call("POST", `/jobs/${job.id}/visits`, { technicianId: tech.id, date });
    if (report) await call("POST", `/my/visits/${v.id}/close-out`, report, tech.cookie);
    return v;
  };
  const seen = (serialNumber: unknown, jobId?: string) => call("POST", "/jobs/seen-before", { serialNumber, jobId });
  const numbers = async (serialNumber: unknown, jobId?: string) => (await seen(serialNumber, jobId)).map((j: { number: number }) => j.number);
  return { h, raw, call, one, two, nandi, peter, newJob, visit, seen, numbers };
}

describe("earlier Jobs for the same serial number", () => {
  it("find each other, however the number was typed", async () => {
    const { newJob, nandi, numbers } = await setup();
    const a = await newJob(nandi, "SN 123-45");
    const b = await newJob(nandi, "sn12345");
    await newJob(nandi, "SN12346");
    expect(await numbers(a.appliance.serialNumber, a.id)).toEqual([b.number]);
    expect(await numbers(b.appliance.serialNumber, b.id)).toEqual([a.number]);
    expect(await numbers("Sn 12345")).toEqual([b.number, a.number]);
  });

  it("are none for a number that says nothing, also when it is on several Jobs", async () => {
    const { newJob, nandi, numbers } = await setup();
    for (const serial of ["N/A", "unknown", "000000"]) {
      await newJob(nandi, serial);
      expect(await numbers(serial)).toEqual([]);
    }
    for (const nothing of [undefined, null, 5, {}, ""]) expect(await numbers(nothing)).toEqual([]);
  });

  it("the database makes the same of every number as the app does", async () => {
    const { newJob, nandi } = await setup();
    const typed = ["SN 123-45", "s/n: 00 604", "A.B_C#1234", "9\u00a09\u20138\u2014765", "tab\t123\n4", "0000604"];
    for (const serial of typed) {
      const { id } = await newJob(nandi, "x1x2x3");
      await env.DB.prepare("UPDATE job SET serial_number = ? WHERE id = ?").bind(serial, id).run();
      expect(await env.DB.prepare("SELECT serial_key FROM job WHERE id = ?").bind(id).first()).toEqual({ serial_key: serialKey(serial) });
    }
  });

  it("say when it was, what was wrong, what was done and what was fitted", async () => {
    const { call, newJob, nandi, peter, one, visit, seen } = await setup();
    const earlier = await newJob(peter, "0000604");
    await visit(earlier, one, "2026-11-03", { result: "Parts needed", workNotes: "The element is burnt", partsNeeded: [{ partNumber: "000111", description: "Element", quantity: 1 }, { description: "Seal", quantity: 1 }] });
    await call("POST", `/jobs/${earlier.id}/parts/move`, { from: "Needed", to: "Arrived" });
    await visit(earlier, one, "2026-11-10", { result: "Finished", workNotes: "Fitted the element" });
    const now = await newJob(nandi, "0000604");
    expect(await seen("0000604", now.id)).toEqual([
      {
        number: earlier.number, status: "To check", day: "2026-11-10", appliance: { type: "Oven", brand: "SMEG", model: "OV-DEMO60" }, customerName: "Peter Sample", mayOpen: true,
        problem: "Not heating",
        reports: [{ day: "2026-11-10", notes: "Fitted the element" }, { day: "2026-11-03", notes: "The element is burnt" }],
        fitted: [{ partNumber: "000111", description: "Element", quantity: 1 }, { partNumber: "", description: "Seal", quantity: 1 }],
      },
    ]);
    // And the other way round: a Job without a Visit has the day it came in.
    expect(await seen("0000604", earlier.id)).toMatchObject([{ number: now.number, day: "2026-11-02", reports: [], fitted: [] }]);
  });

  it("come newest first, and no more than ten", async () => {
    const { newJob, nandi, numbers } = await setup();
    const all: number[] = [];
    for (let i = 0; i < 12; i++) all.push((await newJob(nandi, "0000604")).number);
    expect(await numbers("0000604")).toEqual(all.reverse().slice(0, 10));
  });

  it("follow the number that a report puts on the Job", async () => {
    const { newJob, nandi, one, visit, numbers } = await setup();
    const job = await newJob(nandi, null);
    await visit(job, one, "2026-11-03", { result: "Finished", workNotes: "Cleaned it", serialNumber: "000-0604" });
    expect(await numbers("0000604")).toEqual([job.number]);
  });

  it("have the service report of a Job from Bigin when no visit has one, and not its part without a name", async () => {
    const { newJob, nandi, seen } = await setup();
    const old = await newJob(nandi, "0000604");
    await env.DB.batch([
      env.DB.prepare("INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, service_report, hash, copied_at) VALUES (?, 'happy-appliances', '1', 'Closed', 'New element fitted', '', 0)").bind(old.id),
      env.DB.prepare("INSERT INTO part (id, business_id, job_id, status, part_number, description, quantity) VALUES ('bigin-1', 'happy-appliances', ?, 'Fitted', '', 'Parts from Bigin', 1)").bind(old.id),
    ]);
    expect(await seen("0000604")).toMatchObject([{ reports: [{ day: "2026-11-02", notes: "New element fitted" }], fitted: [] }]);
  });
});

describe("a Technician who looks at them", () => {
  /** A Job of theirs, and an earlier one of the same oven, for somebody else and with another Technician. */
  async function twoJobs() {
    const s = await setup();
    const earlier = await s.newJob(s.peter, "0000604", {
      payerId: (await s.call("POST", "/contacts", { kind: "organisation", name: "Seaview Rentals", phones: ["021 555 0000"], email: "rentals@seaview.example" })).contact.id,
      serviceAddress: { line: "31 Protea Close", suburb: "Fynbos Park" }, gateCode: "#4321", partnerId: "smeg", partnerReference: "000104",
      reportedFault: "Peter from Seaview Rentals: oven at 31 Protea Close is cold. Ring 083 555 0122, gate code #4321",
    });
    await s.visit(earlier, s.two, "2026-11-03", { result: "Finished", workNotes: "Mr Sample let me in. Fitted a new element, mail rentals@seaview.example" });
    const job = await s.newJob(s.nandi, "SN-NEW-1");
    await s.visit(job, s.one, "2026-11-04");
    const ask = (body: object, tech = s.one, id = job.id) => s.raw("POST", `/my/jobs/${id}/seen-before`, body, tech.cookie);
    return { ...s, earlier, job, ask };
  }

  it("gets what was done, and nothing of whoever it was for", async () => {
    const { ask, earlier } = await twoJobs();
    const { status, body } = await ask({ serialNumber: "000 0604" });
    expect(status).toBe(200);
    expect(body).toEqual([
      {
        number: earlier.number, status: "To check", day: "2026-11-03", appliance: { type: "Oven", brand: "SMEG", model: "OV-DEMO60" }, mayOpen: false,
        problem: "[…] from […]: oven at […] is cold. Ring […]",
        reports: [{ day: "2026-11-03", notes: "Mr […] let me in. Fitted a new element, mail […]" }],
        fitted: [],
      },
    ]);
    expect(JSON.stringify(body)).not.toMatch(/peter|sample|seaview|protea|fynbos|555|4321|000104|TechTwo/i);
  });

  it("can only open an earlier Job that was theirs", async () => {
    const { ask, earlier, visit, one, call } = await twoJobs();
    await call("POST", `/jobs/${earlier.id}/transition`, { to: "To book" });
    await visit(earlier, one, "2026-11-05");
    expect((await ask({ serialNumber: "0000604" })).body).toMatchObject([{ number: earlier.number, mayOpen: true }]);
  });

  it("only asks from a Job of theirs, and never the way the Office does", async () => {
    const { ask, two, earlier, raw, one } = await twoJobs();
    expect((await ask({ serialNumber: "0000604" }, two)).status).toBe(404);
    expect((await ask({ serialNumber: "0000604" }, one, earlier.id)).status).toBe(404);
    expect((await raw("POST", "/jobs/seen-before", { serialNumber: "0000604" }, one.cookie)).status).toBe(403);
  });

  it("can ask on a Job that is still copied from Bigin", async () => {
    const { ask, job, earlier } = await twoJobs();
    await env.DB.prepare("INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, hash, copied_at) VALUES (?, 'happy-appliances', '1', 'Doing', '', 0)").bind(job.id).run();
    expect((await ask({ serialNumber: "0000604" })).body).toMatchObject([{ number: earlier.number }]);
  });
});
