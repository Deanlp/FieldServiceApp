import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

interface Listed { jobs: { id: string; number: number; next: string; labels: string[]; partner: string | null; partnerReference: string | null; place: string; customerName: string }[]; page: number; pageSize: number; more: boolean }

async function setup() {
  const h = harness();
  const cookie = await h.setupOwner();
  const owner = (await h.call("GET", "/api/me", undefined, cookie)).body.id as string;
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await h.call(method, `/api${path}`, body, cookie);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const contact = async (name: string, phone: string, more: object = {}) => (await call("POST", "/contacts", { kind: "person", name, phones: [phone], ...more })).contact as { id: string };
  const job = (customerId: string, more: object = {}) =>
    call("POST", "/jobs", { customerId, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, appliance: { type: "Oven" }, reportedFault: "Cold", ...more });
  const list = (query = "") => call("GET", `/jobs${query}`) as Promise<Listed>;
  const numbers = async (query: string) => (await list(query)).jobs.map((j) => j.number);
  const find = (q: string, more = "") => numbers(`?q=${encodeURIComponent(q)}${more}`);
  return { h, owner, call, contact, job, list, numbers, find };
}

describe("searching the Jobs", () => {
  async function filled() {
    const t = await setup();
    const nandi = await t.contact("Nandi Example", "082 555 0101");
    const agent = await t.contact("Peter Sample", "+27 83 555 0122");
    const company = await t.contact("Milkwood Rentals", "021 555 0000", { kind: "organisation" });
    await env.DB.prepare("INSERT INTO contact_company (contact_id, business_id, company_id) VALUES (?, 'happy-appliances', ?)").bind(agent.id, company.id).run();
    await t.job(nandi.id, { partnerId: "smeg", partnerReference: "000104", appliance: { type: "Oven", brand: "SMEG", model: "OV-DEMO60", serialNumber: "SN-DEMO_0604" } }); // 90001
    await t.job(nandi.id, { payerId: agent.id, payerReference: "WO-88", serviceAddress: { line: "2 Lantern Road", suburb: "Seaview" }, appliance: { type: "Dishwasher" } }); // 90002
    await t.job(agent.id, { serviceAddress: { line: "9 Harbour Steps", suburb: "Fynbos Park" } }); // 90003
    return t;
  }

  it.each<[string, string, number[]]>([
    ["name", "nandi", [90002, 90001]],
    ["billing contact", "Peter Sample", [90003, 90002]],
    ["company of the billing contact", "rentals", [90003, 90002]],
    ["AR number", "ar90002", [90002]],
    ["number without AR", "90003", [90003]],
    ["partner number", "000104", [90001]],
    ["partner", "smeg", [90001]],
    ["billing contact's own number", "wo-88", [90002]],
    ["suburb", "FYNBOS", [90003]],
    ["street", "lantern road", [90002]],
    ["phone, with spaces", "082 555 0101", [90002, 90001]],
    ["phone, the end of it", "0122", [90003, 90002]],
    ["phone, the international way", "+27 82 555 0101", [90002, 90001]],
    ["serial number", "demo_0604", [90001]],
    ["appliance", "dishwasher", [90002]],
    ["two words from different places", "nandi seaview", [90002]],
    ["words that never go together", "nandi fynbos", []],
    ["a character that means something in SQL", "100%", []],
    ["a quote", "o'brien", []],
    ["only spaces", "   ", [90003, 90002, 90001]],
  ])("finds them by %s", async (_, q, found) => {
    expect(await (await filled()).find(q)).toEqual(found);
  });

  it("takes a long text without breaking", async () => {
    const { find } = await filled();
    expect(await find("a very long name that nobody has ".repeat(20))).toEqual([]);
  });

  it("goes together with the status", async () => {
    const { call, find, list } = await filled();
    await call("POST", `/jobs/${(await list("?q=90001")).jobs[0]!.id}/transition`, { to: "Closed", reason: "Repaired" });
    expect(await find("nandi", "&open=true")).toEqual([90002]);
    expect(await find("nandi", "&status=Closed")).toEqual([90001]);
    expect(await find("nandi")).toEqual([90002, 90001]);
  });
});

describe("the Job list", () => {
  it("puts the Jobs that still wait for the fee last in To book, and counts each status", async () => {
    const { call, contact, job, numbers, list } = await setup();
    const nandi = await contact("Nandi Example", "082 555 0101");
    await job(nandi.id, { feeBeforeVisit: false });
    await job(nandi.id);
    const paid = await job(nandi.id);
    await job(nandi.id);
    const closed = await job(nandi.id);
    await call("POST", `/jobs/${paid.id}/step`, { step: "feePaid" });
    await call("POST", `/jobs/${closed.id}/transition`, { to: "Closed", reason: "Repaired" });

    expect(await numbers("?status=To%20book")).toEqual([90003, 90001, 90004, 90002]);
    expect(await numbers("?open=true")).toEqual([90004, 90003, 90002, 90001]);
    expect((await list("?status=To%20book")).jobs.map((j) => j.next)).toEqual(["Book the first visit", "Book the first visit", "Waiting for the assessment fee", "Waiting for the assessment fee"]);
    expect(await call("GET", "/jobs/counts")).toEqual({
      "To book": 4, "In progress": 0, "To check": 0, "Waiting for approval": 0, "Waiting for parts": 0, "To submit to SMEG": 0, Closed: 1,
    });
  });

  it("says what happens next and who sent the Job", async () => {
    const { h, call, contact, job, list } = await setup();
    const tech = await call("POST", "/users", { name: "Tumi Technician", email: "tumi@example.co.za", role: "technician" });
    const nandi = await contact("Nandi Example", "082 555 0101");
    const { id } = await job(nandi.id, { partnerId: "smeg", partnerReference: "000104", serviceAddress: { line: "14 Kettle Lane", suburb: "" } });
    await call("POST", `/jobs/${id}/visits`, { technicianId: tech.id, date: "2026-11-05" });
    expect((await list()).jobs[0]).toMatchObject({ next: "Thursday 5 November with Tumi Technician", partner: "SMEG", partnerReference: "000104", place: "14 Kettle Lane" });
    expect((await call("GET", `/jobs/${id}`)).next).toBe("Thursday 5 November with Tumi Technician");
  });

  it("is the Office's, and so are the counts", async () => {
    const { h, call } = await setup();
    await call("POST", "/users", { name: "Tumi Technician", email: "tumi@example.co.za", role: "technician" });
    const tech = await h.signIn("tumi@example.co.za");
    for (const path of ["/api/jobs", "/api/jobs/counts"]) expect((await h.call("GET", path, undefined, tech)).status).toBe(403);
  });

  it("stays fast with 10,000 Jobs, and gives each of them once, page by page", async () => {
    const { owner, list, call, numbers } = await setup();
    const many = "WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 10000)";
    await env.DB.batch([
      env.DB.prepare(`${many} INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) SELECT 'c' || i, 'happy-appliances', 'person', 'Made-up ' || i, 0, 0 FROM n`),
      env.DB.prepare(`${many} INSERT INTO contact_phone (contact_id, position, e164, national) SELECT 'c' || i, 0, '+2782' || printf('%07d', i), '082' || printf('%07d', i) FROM n`),
      env.DB.prepare(
        `${many} INSERT INTO job (id, business_id, number, status, customer_id, payer_id, partner_id, partner_reference, service_line, service_suburb, warranty, appliance_type, brand, serial_number, reported_fault, closed_on, created_at, created_by)
         SELECT 'j' || i, 'happy-appliances', i, CASE WHEN i % 40 THEN 'Closed' ELSE 'To book' END, 'c' || i, 'c' || i, 'smeg', printf('%06d', i), i || ' Kettle Lane', 'Milkwood', 0, 'Oven', 'SMEG', 'SN-' || i, 'Cold', '2026-01-01', 0, ? FROM n`,
      ).bind(owner),
      env.DB.prepare(`${many} INSERT INTO visit (id, business_id, job_id, technician_id, date, start_time, duration_minutes, status, created_at, created_by) SELECT 'v' || i, 'happy-appliances', 'j' || i, ?1, '2026-01-01', '08:00', 60, 'Done', 0, ?1 FROM n`).bind(owner),
    ]);

    const slow: string[] = [];
    for (const path of ["?open=true", "?status=To%20book", "?status=Closed", "", "?page=199", "?open=true&q=made-up%2040", "?q=made-up%209999", "?q=0820000123", "?q=SN-77", "?q=milkwood%20smeg%20oven", "?q=nothing%20like%20it", "/counts"]) {
      await call("GET", `/jobs${path}`);
      const start = performance.now();
      await call("GET", `/jobs${path}`);
      const took = performance.now() - start;
      if (took > 500) slow.push(`${path} took ${Math.round(took)} ms`);
    }
    expect(slow).toEqual([]);

    expect(await list("?page=200")).toMatchObject({ page: 200, pageSize: 50, more: false });
    expect(await list("?page=201")).toMatchObject({ jobs: [], more: false });
    expect((await list("?page=199")).more).toBe(true);
    expect(await numbers("?page=nonsense")).toEqual(await numbers("?page=1"));
    const seen = new Set<number>();
    for (let page = 1; page <= 5; page++) for (const n of await numbers(`?open=true&page=${page}`)) seen.add(n);
    expect([...seen]).toEqual(Array.from({ length: 250 }, (_, i) => 10_000 - 40 * i));
  }, 60_000);
});
