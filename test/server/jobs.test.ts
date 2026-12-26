import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function office() {
  const h = harness();
  const cookie = await h.setupOwner();
  const post = (path: string, body: unknown) => h.call("POST", path, body, cookie);
  const get = (path: string) => h.call("GET", path, undefined, cookie);
  const contact = async (body: Record<string, unknown>) =>
    (await post("/api/contacts", { kind: "person", phones: ["082 123 4567"], ...body })).body.contact as { id: string };
  return { h, cookie, post, get, contact };
}

const quickJob = (customerId: string) => ({
  customerId,
  serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
  warranty: false,
  appliance: { type: "Oven" },
  reportedFault: "Lower oven burner cutting out",
});

describe("creating a Job", () => {
  it("creates a New Job from the quickest path, with the Customer as Payer", async () => {
    const { post, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });

    const res = await post("/api/jobs", quickJob(customer.id));

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      number: 90001,
      status: "To book",
      labels: ["Waiting for fee"],
      feeBeforeVisit: true,
      feePaidAt: null,
      closingReason: null,
      closedOn: null,
      customer: { id: customer.id, name: "Nandi Example" },
      payer: { id: customer.id, name: "Nandi Example" },
      partner: null,
      serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
      warranty: false,
      appliance: { type: "Oven", brand: null, model: null, serialNumber: null, purchaseDate: null },
      reportedFault: "Lower oven burner cutting out",
      faultCategory: null,
      partnerReference: null,
      payerReference: null,
    });
  });

  it("numbers Jobs in sequence", async () => {
    const { post, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });

    const first = await post("/api/jobs", quickJob(customer.id));
    const second = await post("/api/jobs", quickJob(customer.id));

    expect([first.body.number, second.body.number]).toEqual([90001, 90002]);
  });

  it("gives everybody who saves at the same moment a number of their own", async () => {
    const { post, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });
    const saved = await Promise.all(Array.from({ length: 8 }, () => post("/api/jobs", quickJob(customer.id))));
    expect(saved.map((r) => r.status)).toEqual(Array(8).fill(201));
    expect(saved.map((r) => r.body.number).sort()).toEqual([90001, 90002, 90003, 90004, 90005, 90006, 90007, 90008]);
  });

  it("stays clear of the numbers that Bigin still gives out", async () => {
    const { post, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });
    const copied = (await post("/api/jobs", quickJob(customer.id))).body;
    await env.DB.prepare("UPDATE job SET number = 5001 WHERE id = ?").bind(copied.id).run();
    expect((await post("/api/jobs", quickJob(customer.id))).body.number).toBe(90001);
    expect((await post("/api/jobs", quickJob(customer.id))).body.number).toBe(90002);
  });

  it("bills a landlord while the tenant is at the address, and leaves both contacts as they are", async () => {
    const { post, get, contact } = await office();
    const tenant = await contact({ name: "Tenant", addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] });
    const landlord = await contact({ name: "Landlord", phones: ["083 555 0122"], addresses: [{ line: "2 Lantern Road", suburb: "Seaview" }] });
    const res = await post("/api/jobs", { ...quickJob(tenant.id), payerId: landlord.id, serviceAddress: { line: "14 Kettle Lane, cottage", suburb: "Milkwood" }, gateCode: "#4321" });
    expect(res.body).toMatchObject({ customer: { name: "Tenant" }, payer: { name: "Landlord", phone: "+27835550122" }, serviceAddress: { line: "14 Kettle Lane, cottage" }, gateCode: "#4321" });
    expect((await get(`/api/contacts/${tenant.id}`)).body.addresses).toEqual([{ line: "14 Kettle Lane", suburb: "Milkwood" }]);
    expect((await get(`/api/contacts/${landlord.id}`)).body.addresses).toEqual([{ line: "2 Lantern Road", suburb: "Seaview" }]);
  });

  it("always starts in To book, and waits for the fee only when the client pays it", async () => {
    const { post, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });
    const make = async (more: object) => (await post("/api/jobs", { ...quickJob(customer.id), ...more, status: "Closed" })).body;
    const client = { warranty: false, feeBeforeVisit: true };
    const partner = { warranty: false, feeBeforeVisit: false };
    const warranty = { warranty: true, feeBeforeVisit: false };
    expect(await make(client)).toMatchObject({ status: "To book", labels: ["Waiting for fee"] });
    expect(await make({ ...client, partnerId: "smeg" })).toMatchObject({ status: "To book", labels: ["Waiting for fee"] }); // out of warranty
    expect(await make({ ...partner, partnerId: "azoza" })).toMatchObject({ status: "To book", labels: [], warranty: false });
    expect(await make({ ...warranty, partnerId: "smeg" })).toMatchObject({ status: "To book", labels: [], warranty: true });
    expect(await make({ ...warranty, partnerId: "azoza" })).toEqual({ error: "warranty_partner_required" });
  });

  it("records a different Payer, a Partner and both references for a warranty job", async () => {
    const { post, contact } = await office();
    const tenant = await contact({ name: "Tenant" });
    const agent = await contact({ kind: "organisation", name: "Seaview Rentals", phones: ["021 555 0000"] });

    const res = await post("/api/jobs", {
      ...quickJob(tenant.id),
      payerId: agent.id,
      partnerId: "smeg",
      partnerReference: "000052",
      payerReference: "WO-88",
      warranty: true,
      appliance: { type: "Oven", brand: "SMEG", model: " sf6341gvx ", serialNumber: "sndemo001", purchaseDate: "2025-03-01" },
      faultCategory: "Thermocouple / flame failure",
    });

    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      customer: { name: "Tenant" },
      payer: { name: "Seaview Rentals" },
      partner: { id: "smeg", name: "SMEG", showsReleaseForm: false, joinsSmegClaim: true },
      partnerReference: "000052",
      payerReference: "WO-88",
      warranty: true,
      appliance: { type: "Oven", brand: "SMEG", model: "SF6341GVX", serialNumber: "SNDEMO001", purchaseDate: "2025-03-01" },
      faultCategory: "Thermocouple / flame failure",
    });
  });

  it.each([
    ["an unknown Lead Channel", { leadChannel: "Facebook" }, "unknown_lead_channel"],
    ["an unknown Partner", { partnerId: "missing" }, "partner_not_available"],
    ["a warranty but no Partner", { warranty: true }, "warranty_partner_required"],
    ["no appliance type", { appliance: {} }, "appliance_type_required"],
    ["an appliance type not on the list", { appliance: { type: "Toaster oven thing" } }, "unknown_appliance_type"],
    ["a brand not on the list", { appliance: { type: "Oven", brand: "Acme" } }, "unknown_brand"],
    ["a fault category not on the list", { faultCategory: "Gremlins" }, "unknown_fault_category"],
    ["no reported fault", { reportedFault: " " }, "reported_fault_required"],
    ["no service address", { serviceAddress: { line: "", suburb: "" } }, "service_address_required"],
    ["a bad purchase date", { appliance: { type: "Oven", purchaseDate: "31/02/2025" } }, "invalid_purchase_date"],
    ["an unknown Customer", { customerId: "missing" }, "customer_not_found"],
  ])("refuses a Job with %s", async (_name, overrides, error) => {
    const { post, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });

    const res = await post("/api/jobs", { ...quickJob(customer.id), ...overrides });

    expect(res.status).toBe(400);
    expect(res.body.error).toBe(error);
  });

  it("opens a Job by its number too, as in the address of its page", async () => {
    const { post, get, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });
    const { body: job } = await post("/api/jobs", quickJob(customer.id));

    expect((await get("/api/jobs/AR90001")).body).toEqual((await get(`/api/jobs/${job.id}`)).body);
    expect((await get("/api/jobs/ar90001")).body.id).toBe(job.id);
    for (const other of ["AR90002", "90001", "AR", "AR90001x"]) expect((await get(`/api/jobs/${other}`)).status).toBe(404);
  });

  it("opens a Job by id", async () => {
    const { post, get, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });
    const created = await post("/api/jobs", quickJob(customer.id));

    const res = await get(`/api/jobs/${created.body.id}`);

    expect(res.body).toEqual(created.body);
    expect((await get("/api/jobs/missing")).status).toBe(404);
  });
});

describe("a Job that may be there already", () => {
  const alike = async (post: Awaited<ReturnType<typeof office>>["post"], body: object) => (await post("/api/jobs/alike", body)).body as { number: number; samePartnerNumber: boolean }[];

  it("has the same partner number, open or closed", async () => {
    const { post, contact } = await office();
    const [nandi, peter] = [await contact({ name: "Nandi Example" }), await contact({ name: "Peter Sample", phones: ["083 555 0122"] })];
    const { body: job } = await post("/api/jobs", { ...quickJob(nandi.id), partnerId: "azoza", partnerReference: "Az-000205" });
    await post(`/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" });
    const asked = { customerId: peter.id, partnerId: "azoza", partnerReference: " az-000205 ", appliance: { type: "Dishwasher" } };
    expect(await alike(post, asked)).toEqual([{ number: job.number, status: "Closed", appliance: "Oven", customerName: "Nandi Example", samePartnerNumber: true }]);
    expect(await alike(post, { ...asked, partnerId: "smeg" })).toEqual([]);
    expect(await alike(post, { ...asked, partnerReference: "000206" })).toEqual([]);
    expect(await alike(post, { ...asked, partnerId: "", partnerReference: "" })).toEqual([]);
    expect(await alike(post, {})).toEqual([]);
  });

  it("is open, for the same person or phone number and the same kind of appliance", async () => {
    const { post, contact } = await office();
    const nandi = await contact({ name: "Nandi Example", phones: ["082 123 4567", "021 555 0199"] });
    const again = await contact({ name: "N. Example", phones: ["+27 21 555 0199"] });
    const other = await contact({ name: "Peter Sample", phones: ["083 555 0122"] });
    const { body: job } = await post("/api/jobs", { ...quickJob(nandi.id), payerId: other.id });
    const oven = (customerId: string, type = "Oven") => alike(post, { customerId, appliance: { type } });
    for (const id of [nandi.id, again.id]) expect(await oven(id)).toMatchObject([{ number: job.number, samePartnerNumber: false }]);
    expect(await oven(nandi.id, "Dishwasher")).toEqual([]);
    expect(await oven(other.id)).toEqual([]); // whoever gets the bill has many of them
    await post(`/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" });
    expect(await oven(nandi.id)).toEqual([]);
  });

  it("isn't found by a contact without a number, and only warns", async () => {
    const { post, contact } = await office();
    const [a, b] = [await contact({ name: "Nandi Example", phones: [] }), await contact({ name: "Peter Sample", phones: [] })];
    await post("/api/jobs", quickJob(a.id));
    expect(await alike(post, { customerId: b.id, appliance: { type: "Oven" } })).toEqual([]);
    expect((await post("/api/jobs", quickJob(a.id))).status).toBe(201);
  });
});

describe("changing a Job", () => {
  it("takes a warranty only with a partner that joins the monthly claim", async () => {
    const { patch } = await made();
    expect((await patch({ partnerId: "azoza", warranty: true })).body.error).toBe("warranty_partner_required");
    expect((await patch({ partnerId: "smeg", warranty: true, feeBeforeVisit: false })).body).toMatchObject({ warranty: true, partner: { id: "smeg" } });
    for (const partnerId of ["azoza", null]) expect((await patch({ partnerId })).body.error).toBe("warranty_partner_required");
    expect((await patch({ partnerId: "azoza", warranty: false })).body).toMatchObject({ warranty: false, partner: { id: "azoza" } });
  });

  async function made() {
    const o = await office();
    const tenant = await o.contact({ name: "Nandi Example", addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }] });
    const agent = await o.contact({ kind: "organisation", name: "Seaview Rentals", phones: ["021 555 0000"] });
    const { body: job } = await o.post("/api/jobs", { ...quickJob(tenant.id), partnerReference: "000052" });
    const patch = (body: unknown, id = job.id) => o.h.call("PATCH", `/api/jobs/${id}`, body, o.cookie);
    const history = async () => (await o.get(`/api/jobs/${job.id}/timeline`)).body.filter((e: { kind: string }) => e.kind === "edit") as { by: string; at: number; note: string }[];
    return { ...o, tenant, agent, job, patch, history };
  }

  it("changes the problem, the people, the partner and the appliance, and says so in the history", async () => {
    const { h, agent, patch, history, get, job } = await made();
    h.deps.clock.advanceMinutes(60);

    const res = await patch({
      reportedFault: "Trips the power", faultCategory: "Thermocouple / flame failure", customerId: agent.id, payerId: agent.id, payerReference: "WO-88",
      partnerId: "smeg", partnerReference: "000104", warranty: true, feeBeforeVisit: false,
      appliance: { type: "Dishwasher", brand: "smeg", model: " dw-1 ", serialNumber: "sn1", purchaseDate: "2026-01-02" },
    });

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({
      customer: { id: agent.id, name: "Seaview Rentals", phone: "+27215550000" }, payer: { id: agent.id }, payerReference: "WO-88", partner: { id: "smeg" }, partnerReference: "000104", warranty: true,
      feeBeforeVisit: false, labels: [], next: "Book the first visit", reportedFault: "Trips the power", faultCategory: "Thermocouple / flame failure",
      appliance: { type: "Dishwasher", brand: "SMEG", model: "DW-1", serialNumber: "SN1", purchaseDate: "2026-01-02" }, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
    });
    expect((await get(`/api/jobs/${job.id}`)).body).toEqual(res.body);
    expect(await history()).toEqual([
      expect.objectContaining({
        by: "Owner",
        at: h.deps.clock.now(),
        note: [
          "Problem: Lower oven burner cutting out → Trips the power",
          "Fault category: not set → Thermocouple / flame failure",
          "At the address: Nandi Example → Seaview Rentals",
          "Billing contact: Nandi Example → Seaview Rentals",
          "Billing contact's number: not set → WO-88",
          "Partner: not set → SMEG",
          "Partner number: 000052 → 000104",
          "Warranty job: no → yes",
          "Client pays before the visit: yes → no",
          "Appliance: Oven → Dishwasher",
          "Make: not set → SMEG",
          "Model: not set → DW-1",
          "Serial number: not set → SN1",
          "Bought: not set → 2026-01-02",
        ].join("\n"),
      }),
    ]);
  });

  it("changes the Job's address and leaves the Contact's alone", async () => {
    const { tenant, patch, history, get } = await made();
    const { body } = await patch({ serviceAddress: { line: "7 Harbour Steps", suburb: "Seaview" } });
    expect(body.serviceAddress).toEqual({ line: "7 Harbour Steps", suburb: "Seaview" });
    expect((await get(`/api/contacts/${tenant.id}`)).body.addresses).toEqual([{ line: "14 Kettle Lane", suburb: "Milkwood" }]);
    expect((await history()).map((e) => e.note)).toEqual(["Address: 14 Kettle Lane, Milkwood → 7 Harbour Steps, Seaview"]);
  });

  it("leaves alone what isn't sent, and writes nothing when nothing changes", async () => {
    const { job, patch, history } = await made();
    expect((await patch({ appliance: { model: "ov-1" } })).body).toEqual({ ...job, appliance: { ...job.appliance, model: "OV-1" } });
    expect((await patch({ appliance: { model: "OV-1" }, partnerReference: "000052" })).status).toBe(200);
    expect((await patch({})).status).toBe(200);
    expect((await patch({ status: "Closed", number: 5, fromBigin: true })).body).toMatchObject({ status: "To book", number: 90001 });
    expect(await history()).toHaveLength(1);
    expect((await patch({ partnerReference: "" })).body.partnerReference).toBeNull();
  });

  it.each([
    ["an unknown person at the address", { customerId: "missing" }, "customer_not_found"],
    ["an unknown billing contact", { payerId: "missing" }, "payer_not_found"],
    ["an unknown partner", { partnerId: "missing" }, "partner_not_available"],
    ["a warranty but no partner", { warranty: true }, "warranty_partner_required"],
    ["no problem", { reportedFault: " " }, "reported_fault_required"],
    ["no address", { serviceAddress: { line: "", suburb: " " } }, "service_address_required"],
    ["no appliance", { appliance: { type: "" } }, "appliance_type_required"],
    ["an appliance that isn't on the list", { appliance: { type: "Toaster oven thing" } }, "unknown_appliance_type"],
    ["a make that isn't on the list", { appliance: { brand: "Acme" } }, "unknown_brand"],
    ["a bad purchase date", { appliance: { purchaseDate: "2026-02-31" } }, "invalid_purchase_date"],
    ["a gate code as long as a letter", { gateCode: "x".repeat(101) }, "too_long"],
  ])("refuses %s, and saves none of it", async (_, body, error) => {
    const { job, patch, get, history } = await made();
    expect(await patch({ partnerReference: "000999", ...body })).toMatchObject({ status: 400, body: { error } });
    expect((await get(`/api/jobs/${job.id}`)).body).toEqual(job);
    expect(await history()).toEqual([]);
  });

  it("keeps a partner that was switched off since, and doesn't offer it to another Job", async () => {
    const { h, cookie, tenant, patch, post } = await made();
    await patch({ partnerId: "azoza" });
    await h.call("PATCH", "/api/settings/partners/azoza", { active: false }, cookie);
    expect((await patch({ partnerId: "azoza", partnerReference: "000007" })).body).toMatchObject({ partner: { id: "azoza" }, partnerReference: "000007" });
    expect((await patch({ partnerId: null })).body.partner).toBeNull();
    expect((await patch({ partnerId: "azoza" })).body.error).toBe("partner_not_available");
    expect((await post("/api/jobs", { ...quickJob(tenant.id), partnerId: "azoza" })).body.error).toBe("partner_not_available");
  });

  it("keeps the gate code out of the history, and wipes it when the Job closes", async () => {
    const { job, patch, post, history } = await made();
    expect((await patch({ gateCode: " #4417 " })).body.gateCode).toBe("#4417");
    await patch({ gateCode: "#5528" });
    await patch({ gateCode: "" });
    await patch({ gateCode: "#6639" });
    expect((await history()).map((e) => e.note)).toEqual(["Gate code added", "Gate code changed", "Gate code removed", "Gate code added"]);
    await post(`/api/jobs/${job.id}/step`, { step: "feePaid" });
    expect((await post(`/api/jobs/${job.id}/transition`, { to: "To check" })).body.gateCode).toBe("#6639");
    expect((await post(`/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" })).body.gateCode).toBeNull();
    expect((await post(`/api/jobs/${job.id}/transition`, { to: "To book", note: "It broke again" })).body.gateCode).toBeNull();
    const { results } = await env.DB.prepare("SELECT note FROM job_event UNION ALL SELECT gate_code FROM job").all();
    expect(JSON.stringify(results)).not.toMatch(/4417|5528|6639/);
  });

  it("doesn't say that it changed a Job that somebody closed in the same moment", async () => {
    const { job, patch, history, post } = await made();
    const [changed, closed] = await Promise.all([patch({ reportedFault: "Trips the power" }), post(`/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" })]);
    expect(closed.status).toBe(200);
    expect(await history()).toHaveLength(changed.status === 200 ? 1 : 0);
  });

  it("refuses a closed Job, one that isn't there, and a Technician", async () => {
    const { h, cookie, job, patch, post } = await made();
    await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, cookie);
    expect((await h.call("PATCH", `/api/jobs/${job.id}`, { reportedFault: "X" }, await h.signIn("tech@example.co.za"))).status).toBe(403);
    expect((await patch({ reportedFault: "X" }, "missing")).status).toBe(404);
    await post(`/api/jobs/${job.id}/transition`, { to: "Closed", reason: "Repaired" });
    expect(await patch({ reportedFault: "X" })).toMatchObject({ status: 400, body: { error: "job_not_open" } });
  });
});

describe("pick-lists", () => {
  it("come with sensible starting values", async () => {
    const { get } = await office();

    const res = await get("/api/picklists");

    expect(res.body.applianceType).toContain("Oven");
    expect(res.body.brand[0]).toBe("SMEG");
    expect(res.body.faultCategory).toContain("Thermocouple / flame failure");
  });

  it("can be added to, without case-insensitive duplicates", async () => {
    const { post, get, contact } = await office();

    expect((await post("/api/picklists/brand", { value: "Falcon" })).status).toBe(201);
    expect((await post("/api/picklists/brand", { value: "falcon" })).status).toBe(200);
    expect((await get("/api/picklists")).body.brand.filter((b: string) => b.toLowerCase() === "falcon")).toEqual(["Falcon"]);

    const customer = await contact({ name: "Nandi Example" });
    const res = await post("/api/jobs", { ...quickJob(customer.id), appliance: { type: "Oven", brand: "falcon" } });
    expect(res.body.appliance.brand).toBe("Falcon");
  });

  it("rejects unknown lists", async () => {
    const { post } = await office();
    expect((await post("/api/picklists/colour", { value: "Red" })).status).toBe(404);
  });
});

describe("a Contact's Jobs", () => {
  it("lists every Job the Contact is on, and in which role", async () => {
    const { post, get, contact } = await office();
    const tenant = await contact({ name: "Tenant" });
    const agent = await contact({ kind: "organisation", name: "Agent", phones: ["021 555 0000"] });
    const job = await post("/api/jobs", { ...quickJob(tenant.id), payerId: agent.id });

    const res = await get(`/api/contacts/${agent.id}/jobs`);

    expect(res.body).toEqual([
      { id: job.body.id, address: "14 Kettle Lane, Milkwood", person: null, number: 90001, status: "To book", createdAt: job.body.createdAt, applianceType: "Oven", reportedFault: "Lower oven burner cutting out", roles: ["Payer"] },
    ]);
    expect((await get(`/api/contacts/${tenant.id}/jobs`)).body[0].roles).toEqual(["Customer"]);
  });
});

describe("access", () => {
  it("Technicians cannot create Jobs or read pick-list admin", async () => {
    const { h, cookie, contact } = await office();
    const customer = await contact({ name: "Nandi Example" });
    await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, cookie);
    const tech = await h.signIn("tech@example.co.za");

    expect((await h.call("POST", "/api/jobs", quickJob(customer.id), tech)).status).toBe(403);
    expect((await h.call("POST", "/api/picklists/brand", { value: "X" }, tech)).status).toBe(403);
  });
});
