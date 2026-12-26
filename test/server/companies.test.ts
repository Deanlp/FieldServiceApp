import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const add = async (body: Record<string, unknown>) => (await call("POST", "/contacts", { kind: "person", phones: [], ...body })).body.contact;
  const company = await add({ kind: "organisation", name: "Milkwood Rentals", phones: ["021 555 0101"], email: "quotes@milkwood.example" });
  const agent = await add({ name: "Aisha Testcase", phones: ["082 555 0101"], email: "aisha@milkwood.example", companyId: company.id });
  const newJob = async (customerId: string, payerId = customerId, line = "18 Acorn Street") =>
    (await call("POST", "/jobs", { customerId, payerId, serviceAddress: { line, suburb: "Milkwood" }, appliance: { type: "Oven" }, reportedFault: "Cold", feeBeforeVisit: false })).body;
  const get = async (path: string) => (await call("GET", path)).body;
  const history = async (id: string) => (await get(`/contacts/${id}/history`)).map((e: { note: string }) => e.note);
  const office = async () => {
    await call("POST", "/users", { name: "Odette Office", email: "odette@example.co.za", role: "office" });
    return h.signIn("odette@example.co.za");
  };
  return { h, call, add, company, agent, newJob, get, history, office };
}
const names = (list: { name: string }[]) => list.map((c) => c.name);

describe("the two lists", () => {
  it("holds contacts and companies apart, by name, with their numbers", async () => {
    const { add, company, agent, newJob, get } = await setup();
    const zanele = await add({ name: "zanele Pretend", phones: ["071 555 0123"] });
    await newJob(zanele.id, agent.id);
    const people = await get("/contacts/list?kind=person");
    expect(people.contacts.map((c: any) => [c.name, c.jobs, c.company?.name ?? null])).toEqual([["Aisha Testcase", 1, "Milkwood Rentals"], ["zanele Pretend", 1, null]]);
    expect([people.counts, people.more]).toEqual([{ person: 2, organisation: 1 }, false]);
    const companies = await get("/contacts/list?kind=organisation");
    expect(companies.contacts.map((c: any) => [c.id, c.peopleCount])).toEqual([[company.id, 1]]);
  });

  it("finds by name, phone or email in the list that is open", async () => {
    const { get } = await setup();
    for (const q of ["aisha", "082 555", "+27 82 555 0101", "aisha@milkwood"]) expect([q, names((await get(`/contacts/list?q=${encodeURIComponent(q)}`)).contacts)]).toEqual([q, ["Aisha Testcase"]]);
    for (const q of ["rentals", "021 555", "quotes@"]) expect([q, names((await get(`/contacts/list?kind=organisation&q=${encodeURIComponent(q)}`)).contacts)]).toEqual([q, ["Milkwood Rentals"]]);
    expect((await get("/contacts/list?q=nobody")).contacts).toEqual([]);
    expect((await get("/contacts/list?q=%25")).contacts).toHaveLength(1); // a % alone finds everybody, and doesn't break it
  });

  it("comes in pages of 50", async () => {
    const { get } = await setup();
    await env.DB.batch(Array.from({ length: 60 }, (_, i) => env.DB.prepare("INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES (?1, 'happy-appliances', 'person', ?1, 0, 0)").bind(`P${100 + i}`)));
    const [one, two] = [await get("/contacts/list"), await get("/contacts/list?page=2")];
    expect([one.contacts.length, one.more, two.contacts.length, two.more]).toEqual([50, true, 11, false]);
    expect(new Set([...names(one.contacts), ...names(two.contacts)]).size).toBe(61);
  });
});

describe("a contact and a company", () => {
  it("works with and without a company, and keeps notes", async () => {
    const { call, add, company, agent, get } = await setup();
    const alone = await add({ name: "Thabo Fictional", notes: " Rings twice " });
    expect([alone.company, alone.notes]).toEqual([null, "Rings twice"]);
    expect(agent.company).toEqual({ id: company.id, name: "Milkwood Rentals" });
    expect(names((await get(`/contacts/${company.id}`)).people)).toEqual(["Aisha Testcase"]);
    // What isn't sent stays.
    const changed = (await call("PATCH", `/contacts/${agent.id}`, { kind: "person", name: "Aisha T", phones: [] })).body.contact;
    expect([changed.name, changed.company?.id]).toEqual(["Aisha T", company.id]);
  });

  it("shows the jobs of a company's contacts, with who it is and in which role", async () => {
    const { add, company, agent, newJob, get } = await setup();
    const tenant = await add({ name: "Zanele Pretend" });
    const billed = await newJob(tenant.id, agent.id);
    const own = await newJob(company.id);
    const both = await newJob(agent.id);
    await newJob(tenant.id);
    expect((await get(`/contacts/${company.id}/jobs`)).map((j: any) => [j.number, j.person, j.roles, j.address])).toEqual([
      [both.number, "Aisha Testcase", ["Customer", "Payer"], "18 Acorn Street, Milkwood"],
      [own.number, null, ["Customer", "Payer"], "18 Acorn Street, Milkwood"],
      [billed.number, "Aisha Testcase", ["Payer"], "18 Acorn Street, Milkwood"],
    ]);
    expect((await get(`/contacts/${agent.id}/jobs`)).map((j: any) => [j.number, j.person, j.roles])).toEqual([[both.number, null, ["Customer", "Payer"]], [billed.number, null, ["Payer"]]]);
  });

  it("keeps the contact and the jobs when somebody leaves the company", async () => {
    const { call, company, agent, newJob, get, history } = await setup();
    const job = await newJob(agent.id);
    await call("PATCH", `/contacts/${agent.id}`, { ...agent, companyId: null });
    expect((await get(`/contacts/${agent.id}`)).company).toBeNull();
    expect((await get(`/contacts/${agent.id}/jobs`)).map((j: any) => j.id)).toEqual([job.id]);
    expect(await get(`/contacts/${company.id}/jobs`)).toEqual([]);
    expect((await history(agent.id)).at(-1)).toBe("Company: Milkwood Rentals → not set");
  });

  it("refuses a company that isn't one, and long notes", async () => {
    const { call, agent, company } = await setup();
    const tryIt = async (body: object) => (await call("POST", "/contacts", { kind: "person", name: "X", ...body })).body.error;
    expect(await tryIt({ companyId: agent.id })).toBe("company_not_found");
    expect(await tryIt({ companyId: "missing" })).toBe("company_not_found");
    expect(await tryIt({ notes: "x".repeat(5001) })).toBe("notes_too_long");
    const res = await call("PATCH", `/contacts/${company.id}`, { kind: "person", name: "Milkwood Rentals" });
    expect([res.status, res.body.error]).toEqual([409, "company_has_people"]);
  });
});

describe("the history", () => {
  it("says who changed what, when, and what it was before", async () => {
    const { h, call, agent, get, office } = await setup();
    const cookie = await office();
    h.deps.clock.advanceMinutes(5);
    await call("PATCH", `/contacts/${agent.id}`, { ...agent, phones: ["083 555 0102"], email: null, addresses: [{ line: "3 Beacon Hill", suburb: "Seaview" }], notes: "New number" }, cookie);
    const events = await get(`/contacts/${agent.id}/history`);
    expect(events.map((e: any) => [e.by, e.note])).toEqual([
      [expect.any(String), "Added"],
      ["Odette Office", "Phone: 082 555 0101 → 083 555 0102\nEmail: aisha@milkwood.example → not set\nAddress: not set → 3 Beacon Hill, Seaview\nNotes: not set → New number"],
    ]);
    expect(events[1].at - events[0].at).toBe(5 * 60_000);
    // Saving without a change adds nothing.
    await call("PATCH", `/contacts/${agent.id}`, { ...(await get(`/contacts/${agent.id}`)) });
    expect(await get(`/contacts/${agent.id}/history`)).toHaveLength(2);
    expect((await call("GET", "/contacts/missing/history")).status).toBe(404);
  });
});

describe("deleting", () => {
  it("is refused while the contact is on a job, in either role", async () => {
    const { call, add, agent, newJob, get } = await setup();
    const tenant = await add({ name: "Zanele Pretend" });
    await newJob(tenant.id, agent.id);
    for (const id of [tenant.id, agent.id]) {
      const res = await call("DELETE", `/contacts/${id}`);
      expect([res.status, res.body]).toEqual([409, { error: "contact_has_jobs" }]);
      expect((await get(`/contacts/${id}`)).id).toBe(id);
    }
  });

  it("is refused for somebody who was sent a message, also once they are off the job", async () => {
    const { call, add, agent, newJob, get } = await setup();
    const tenant = await add({ name: "Zanele Pretend", phones: ["071 555 0123"] });
    const job = await newJob(tenant.id, agent.id);
    const tech = (await call("POST", "/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
    await call("POST", `/jobs/${job.id}/visits`, { technicianId: tech.id, date: "2026-11-03" });
    expect((await call("POST", `/jobs/${job.id}/messages`, { kind: "booked", to: "atAddress", text: "Hi" })).status).toBeLessThan(300);
    expect((await call("PATCH", `/jobs/${job.id}`, { customerId: agent.id })).status).toBe(200);
    expect(await get(`/contacts/${tenant.id}/jobs`)).toEqual([]);

    const res = await call("DELETE", `/contacts/${tenant.id}`);
    expect([res.status, res.body]).toEqual([409, { error: "contact_has_messages" }]);
    expect((await get(`/contacts/${tenant.id}`)).id).toBe(tenant.id);
    expect((await get(`/jobs/${job.id}/messages`)).opened).toEqual([expect.objectContaining({ to: "Zanele Pretend", text: "Hi" })]);
  });

  it("takes the contact and its details, and leaves the people of a company", async () => {
    const { call, company, agent, get } = await setup();
    expect((await call("DELETE", `/contacts/${company.id}`)).status).toBe(200);
    expect((await call("GET", `/contacts/${company.id}`)).status).toBe(404);
    expect((await get(`/contacts/${agent.id}`)).company).toBeNull();
    await call("DELETE", `/contacts/${agent.id}`);
    for (const table of ["contact", "contact_phone", "contact_address", "contact_company", "contact_event"]) expect([table, (await env.DB.prepare(`SELECT COUNT(*) AS n FROM ${table}`).first<{ n: number }>())!.n]).toEqual([table, 0]);
    expect((await call("DELETE", "/contacts/missing")).status).toBe(404);
  });
});

describe("merging two that are the same", () => {
  it("moves every job and message, keeps what was chosen, and says so in both histories", async () => {
    const { call, add, company, agent, newJob, get, history } = await setup();
    const twin = await add({ name: "A. Testcase", phones: ["084 555 0103"], notes: "Call after four", addresses: [{ line: "3 Beacon Hill", suburb: "Seaview" }] });
    const [first, second, third] = [await newJob(agent.id), await newJob(twin.id, agent.id), await newJob(agent.id, twin.id)];
    const tech = (await call("POST", "/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
    const visit = (await call("POST", `/jobs/${second.id}/visits`, { technicianId: tech.id, date: "2026-11-03" })).body;
    await call("POST", `/jobs/${second.id}/messages`, { kind: "booked", to: "atAddress", text: "Hi" });
    await call("POST", `/jobs/${first.id}/transition`, { to: "Closed", reason: "Cancelled" });

    const res = await call("POST", `/contacts/${agent.id}/merge`, { other: twin.id, keep: { name: "Aisha Testcase", phones: ["+27845550103", "+27825550101"], email: "aisha@milkwood.example", addresses: twin.addresses, notes: twin.notes, companyId: company.id } });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: agent.id, name: "Aisha Testcase", phones: ["+27845550103", "+27825550101"], notes: "Call after four", company: { id: company.id }, addresses: [{ line: "3 Beacon Hill", suburb: "Seaview" }] });
    expect((await call("GET", `/contacts/${twin.id}`)).status).toBe(404);

    expect((await get(`/contacts/${agent.id}/jobs`)).map((j: any) => [j.number, j.roles])).toEqual([[third.number, ["Customer", "Payer"]], [second.number, ["Customer", "Payer"]], [first.number, ["Customer", "Payer"]]]);
    expect(await get(`/jobs/${second.id}/visits`)).toEqual([expect.objectContaining({ id: visit.id })]);
    expect((await get(`/jobs/${second.id}/messages`)).opened).toHaveLength(1);
    expect((await env.DB.prepare("SELECT contact_id FROM client_message").first<{ contact_id: string }>())!.contact_id).toBe(agent.id);
    expect((await env.DB.prepare("PRAGMA foreign_key_check").all()).results).toEqual([]);

    expect(await history(agent.id)).toEqual([
      "Added",
      "A. Testcase: Added",
      "Merged with A. Testcase, which was: 084 555 0103; 3 Beacon Hill, Seaview; Call after four\nPhone: 082 555 0101 → 084 555 0103, 082 555 0101\nAddress: not set → 3 Beacon Hill, Seaview\nNotes: not set → Call after four",
    ]);
    const notes = async (id: string) => (await get(`/jobs/${id}/timeline`)).map((e: any) => e.note).filter(Boolean);
    expect(await notes(second.id)).toContain("At the address: A. Testcase → Aisha Testcase, merged as the same person");
    expect(await notes(third.id)).toContain("Billing contact: A. Testcase → Aisha Testcase, merged as the same person");
    expect(JSON.stringify(await notes(first.id))).not.toContain("merged");
  });

  it("moves the people of a company", async () => {
    const { call, add, company, agent, get } = await setup();
    const twin = await add({ kind: "organisation", name: "Milkwood Rentals (Pty) Ltd" });
    expect((await call("POST", `/contacts/${twin.id}/merge`, { other: company.id, keep: { name: "Milkwood Rentals" } })).status).toBe(200);
    expect((await get(`/contacts/${agent.id}`)).company).toEqual({ id: twin.id, name: "Milkwood Rentals" });
  });

  it("is only for the owner, and only for two of a kind that belong to the app", async () => {
    const { call, add, company, agent, office } = await setup();
    const twin = await add({ name: "A. Testcase" });
    const merge = async (id: string, other: string, cookie?: string) => {
      const { status, body } = await call("POST", `/contacts/${id}/merge`, { other, keep: { name: "X" } }, cookie);
      return [status, body.error];
    };
    expect(await merge(agent.id, twin.id, await office())).toEqual([403, "forbidden"]);
    expect(await merge(agent.id, agent.id)).toEqual([400, "same_contact"]);
    expect(await merge(agent.id, "missing")).toEqual([404, "not_found"]);
    expect(await merge(agent.id, company.id)).toEqual([400, "different_kinds"]);
    await env.DB.prepare("INSERT INTO contact_bigin (business_id, contact_id, module, bigin_id, hash, copied_at) VALUES ('happy-appliances', ?, 'Contacts', 'b1', 'x', 0)").bind(twin.id).run();
    expect(await merge(agent.id, twin.id)).toEqual([409, "change_in_bigin"]);
    expect(await merge(twin.id, agent.id)).toEqual([409, "change_in_bigin"]);
  });
});

describe("a contact that comes from Bigin", () => {
  it("can't be changed or deleted here", async () => {
    const { call, agent } = await setup();
    await env.DB.prepare("INSERT INTO contact_bigin (business_id, contact_id, module, bigin_id, hash, copied_at) VALUES ('happy-appliances', ?, 'Contacts', 'b1', 'x', 0)").bind(agent.id).run();
    for (const [method, body] of [["PATCH", { ...agent, companyId: null }], ["DELETE", undefined]] as const) {
      const res = await call(method, `/contacts/${agent.id}`, body);
      expect([method, res.status, res.body]).toEqual([method, 409, { error: "change_in_bigin" }]);
    }
  });
});
