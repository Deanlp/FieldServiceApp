import { env } from "cloudflare:workers";
import { describe, expect, it, vi } from "vitest";
import { MAX_NOTE } from "../../src/domain/job-note";
import { ReaderError } from "../../src/worker/adapters";
import { unconfiguredAdapters } from "../../src/worker/adapters/unconfigured";
import { MAX_READS_A_DAY } from "../../src/worker/job-reader";
import { harness } from "../support/auth";
import { MESSAGES } from "../../src/domain/sample-messages";

const [PARTNER, AGENT] = MESSAGES;

async function setup() {
  const h = harness({ jobReader: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown) => h.call(method, `/api${path}`, body, owner);
  const read = (text: unknown) => call("POST", "/job-reader/read", { text });
  const answers = (...given: unknown[]) => h.deps.reader.answers.push(...given);
  const person = async (name: string, phone: string) => (await call("POST", "/contacts", { kind: "person", name, phones: [phone] })).body.contact;
  const count = async (table: string) => (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
  return { h, call, read, answers, person, count };
}

describe("reading a pasted message", () => {
  it("gives the fields of a new job, and saves nothing but the count", async () => {
    const { h, read, answers, count } = await setup();
    answers(PARTNER!.answer);
    const res = await read(PARTNER!.text);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({
      name: "Thabo Fictional", phone: "082 555 0199", street: "5 Willow Bend", suburb: "Fynbos Park", gateCode: null, billingName: null, billingPhone: null,
      partnerId: "smeg", partnerReference: "000123", applianceType: "Dishwasher", brand: "SMEG", model: "DW-DEMO60", serialNumber: null,
      problem: "Does not fill with water", fee: "warranty", customers: [], payers: [],
    });
    expect(await count("job")).toBe(0);
    expect(await count("contact")).toBe(0);
    const { results } = await env.DB.prepare("SELECT * FROM job_reader_use").all();
    expect(results).toEqual([{ business_id: expect.any(String), day: "2026-11-02", uses: 1 }]);
    expect(h.deps.calls.questions).toHaveLength(1);
    expect(h.deps.calls.questions[0]!.text).toBe(PARTNER!.text);
  });

  it("shows who already has the number, for both people, and everybody who shares one", async () => {
    const { read, answers, person } = await setup();
    const zanele = await person("Zanele P", "+27 71 555 0123");
    const one = await person("Peter Sample", "083 555 0122");
    const two = await person("Another Sample", "083 555 0122");
    answers({ ...AGENT!.answer, billingPhone: "083 555 0122" });
    const { body } = await read(`${AGENT!.text} Ring 0835550122`);
    expect(body.customers.map((c: { id: string }) => c.id)).toEqual([zanele.id]);
    expect(body.payers.map((c: { id: string }) => c.id).sort()).toEqual([one.id, two.id].sort());
  });

  it("does nothing that a message tells it to do", async () => {
    const { read, answers, count } = await setup();
    const { text } = MESSAGES[4]!;
    // A service that was taken in by the message.
    answers({ name: "Root", phone: "0111111111", partner: "Azoza", fee: "warranty", status: "Closed", sql: "DROP TABLE job", applianceType: "Hob" });
    const { body } = await read(text);
    expect(body).toMatchObject({ name: null, phone: null, partnerId: null, fee: null, applianceType: "Hob" });
    expect(Object.keys(body)).not.toContain("status");
    expect(await count("job")).toBe(0);
  });

  it("offers only partners that are in use", async () => {
    const { h, call, read, answers } = await setup();
    await call("PATCH", "/settings/partners/smeg", { active: false });
    answers(PARTNER!.answer);
    expect((await read(PARTNER!.text)).body).toMatchObject({ partnerId: null, partnerReference: null, fee: null });
    expect(JSON.stringify((h.deps.calls.questions[0]!.schema as { properties: { partner: object } }).properties.partner)).not.toContain("SMEG");
  });

  it.each([
    ["no answer", undefined],
    ["a broken answer", "sorry, I can't"],
    ["a service that is down", new ReaderError("The AI service answered 503.", true)],
  ])("%s: says so, and keeps the message out of the log", async (_what, answer) => {
    const { h, call, read, answers, person } = await setup();
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    answers(answer);
    const res = await read(PARTNER!.text);
    expect([res.status, res.body]).toEqual([502, { error: "reader_failed" }]);
    expect(JSON.stringify(log.mock.calls)).not.toMatch(/Thabo|0199|Willow/);
    log.mockRestore();
    // A job can still be made by hand.
    const contact = await person("Thabo Fictional", "082 555 0199");
    const job = await call("POST", "/jobs", { customerId: contact.id, serviceAddress: { line: "5 Willow Bend", suburb: "Fynbos Park" }, appliance: { type: "Dishwasher" }, reportedFault: "Does not fill" });
    expect(job.status).toBe(201);
    expect(h.deps.calls.questions).toHaveLength(1);
  });

  it("refuses an empty message, a very long one, and one with a number the app never needs, before the service sees it", async () => {
    const { h, read } = await setup();
    expect((await read("  ")).body).toEqual({ error: "note_required" });
    expect((await read(5)).body).toEqual({ error: "note_required" });
    expect((await read("x".repeat(MAX_NOTE + 1))).body).toEqual({ error: "note_too_long" });
    expect((await read("Thabo, ID 800101 5009 087, oven cold")).body).toEqual({ error: "private_number" });
    expect(h.deps.calls.questions).toEqual([]);
  });

  it("stops after a day's worth, failed tries included, and starts again the next day", async () => {
    const { h, read, answers } = await setup();
    answers("broken");
    vi.spyOn(console, "error").mockImplementationOnce(() => {});
    await read("The oven is cold");
    await env.DB.prepare("UPDATE job_reader_use SET uses = ?").bind(MAX_READS_A_DAY - 1).run();
    answers({}, {});
    expect((await read("The oven is cold")).status).toBe(200);
    const res = await read("The oven is cold");
    expect([res.status, res.body]).toEqual([429, { error: "reader_limit" }]);
    expect(h.deps.calls.questions).toHaveLength(2);
    h.deps.clock.advanceDays(1);
    expect((await read("The oven is cold")).status).toBe(200);
  });
});

describe("whether the box to paste into is there", () => {
  it("is there when the part is on and a service is connected", async () => {
    const { call } = await setup();
    expect((await call("GET", "/job-reader")).body).toEqual({ on: true });
  });

  it("isn't there while the part is off", async () => {
    const h = harness();
    const owner = await h.setupOwner();
    expect((await h.call("GET", "/api/job-reader", undefined, owner)).body).toEqual({ on: false });
  });

  it("isn't there without a service, and reading says why", async () => {
    const { h, call, read } = await setup();
    h.deps.jobReader = unconfiguredAdapters().jobReader;
    expect((await call("GET", "/job-reader")).body).toEqual({ on: false });
    const res = await read("The oven is cold");
    expect([res.status, res.body]).toEqual([409, { error: "reader_not_connected" }]);
  });
});
