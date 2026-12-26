import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { clientMessage, type MessageJob } from "../../src/domain/client-messages";
import { MESSAGE_KINDS } from "../../src/domain/message-wording";
import { businessDb, FIRST_BUSINESS } from "../../src/worker/business";
import { loadSettings } from "../../src/worker/settings";
import { harness } from "../support/auth";

const db = businessDb(env.DB, FIRST_BUSINESS);
const DAY = "2026-11-02";

async function setup() {
  const h = harness();
  const owner = await h.setupOwner();
  const technician = (await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, owner)).body;
  await h.call("POST", "/api/users", { name: "Office", email: "office@example.co.za", role: "office" }, owner);
  const tech = await h.signIn("tech@example.co.za");
  const office = await h.signIn("office@example.co.za");
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const customer = (await call("POST", "/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const newJob = (more: Record<string, unknown> = {}) =>
    call("POST", "/jobs", { customerId: customer.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, warranty: false, appliance: { type: "Oven" }, reportedFault: "Not heating", ...more }, office);
  /** Adds a Partner and answers it as the settings show it. */
  const addPartner = async (name: string, rules: object = {}) => (await call("POST", "/settings/partners", { name, ...rules })).body.partners.at(-1) as { id: string };
  const dropdown = async () => (await call("GET", "/partners", undefined, office)).body.map((p: { name: string }) => p.name);
  /** Takes a Job through a finished Visit and the check. Answers where it ends. */
  const finish = async (job: { id: string }) => {
    const visit = (await call("POST", `/jobs/${job.id}/visits`, { technicianId: technician.id, date: DAY })).body;
    await call("POST", `/my/visits/${visit.id}/close-out`, { result: "Finished", workNotes: "Fixed" }, tech);
    return (await call("POST", `/jobs/${job.id}/step`, { step: "checked" }, office)).body.status;
  };
  return { call, office, tech, newJob, addPartner, dropdown, finish };
}

describe("who can use the settings", () => {
  it("only the owner opens or changes them", async () => {
    const { call, office, tech } = await setup();
    const routes: [string, string, object?][] = [
      ["GET", "/settings"],
      ["PATCH", "/settings", { fee: "1", messageName: "Changed", coverPeriod: "Changed" }],
      ["PUT", "/settings/messages/booked", { text: "Changed" }],
      ["POST", "/settings/partners", { name: "Changed" }],
      ["PATCH", "/settings/partners/smeg", { name: "Changed", active: false }],
    ];
    const before = (await call("GET", "/settings")).body;
    for (const cookie of [office, tech]) for (const [method, path, body] of routes) expect([path, (await call(method, path, body, cookie)).status]).toEqual([path, 403]);
    expect((await call("GET", "/settings")).body).toEqual(before);
  });

  it("the office sees the dropdown, a technician doesn't", async () => {
    const { call, tech, dropdown } = await setup();
    expect(await dropdown()).toEqual(["SMEG", "Azoza", "Hirschs"]);
    expect((await call("GET", "/partners", undefined, tech)).status).toBe(403);
  });
});

describe("partners", () => {
  it("a new one can be used on a Job straight away", async () => {
    const { call, newJob, addPartner, dropdown } = await setup();
    const partner = await addPartner("  Made-up   Partner ", { showsReleaseForm: true });
    expect(partner).toEqual({ id: expect.any(String), name: "Made-up Partner", active: true, showsReleaseForm: true, joinsSmegClaim: false });
    expect(await dropdown()).toContain("Made-up Partner");

    const job = await newJob({ partnerId: partner.id, partnerReference: "000052" });
    expect(job.body).toMatchObject({ partner: { id: partner.id, name: "Made-up Partner", showsReleaseForm: true, joinsSmegClaim: false }, partnerReference: "000052", feeBeforeVisit: false });
    expect((await call("GET", `/jobs/${(await newJob()).body.id}`)).body).toMatchObject({ partner: null, leadChannel: null, feeBeforeVisit: true });
  });

  it("one that is switched off leaves the dropdown, and old Jobs keep it", async () => {
    const { call, newJob, dropdown } = await setup();
    const old = (await newJob({ partnerId: "azoza" })).body;
    await call("PATCH", "/settings/partners/azoza", { active: false });

    expect(await dropdown()).toEqual(["SMEG", "Hirschs"]);
    expect((await newJob({ partnerId: "azoza" })).body).toEqual({ error: "partner_not_available" });
    expect((await call("GET", `/jobs/${old.id}`)).body.partner).toMatchObject({ name: "Azoza", showsReleaseForm: true });

    await call("PATCH", "/settings/partners/azoza", { active: true });
    expect(await dropdown()).toEqual(["SMEG", "Azoza", "Hirschs"]);
  });

  it("a new name shows on old Jobs, and keeps the rules", async () => {
    const { call, newJob } = await setup();
    const job = (await newJob({ partnerId: "smeg" })).body;
    await call("PATCH", "/settings/partners/smeg", { name: "Renamed" });
    expect((await call("GET", `/jobs/${job.id}`)).body.partner).toEqual({ id: "smeg", name: "Renamed", showsReleaseForm: false, joinsSmegClaim: true });
  });

  it("no two have the same name, whatever the capitals", async () => {
    const { call } = await setup();
    expect((await call("POST", "/settings/partners", { name: "smeg" })).body).toEqual({ error: "partner_name_taken" });
    expect((await call("PATCH", "/settings/partners/azoza", { name: "SMEG" })).body).toEqual({ error: "partner_name_taken" });
    expect((await call("PATCH", "/settings/partners/smeg", { name: "Smeg" })).status).toBe(200);
    expect((await call("POST", "/settings/partners", { name: " " })).body).toEqual({ error: "partner_name_required" });
    expect((await call("PATCH", "/settings/partners/missing", { name: "X" })).status).toBe(404);
  });

  it("only the claim rule sends a finished warranty Job to the monthly claim, never the name", async () => {
    const { call, newJob, addPartner, finish } = await setup();
    const joins = await addPartner("Joins", { joinsSmegClaim: true });
    const doesNot = await addPartner("Doesn't");
    const warranty = async (partnerId: string) => (await newJob({ partnerId, warranty: true })).body;

    expect(await finish(await warranty(joins.id))).toBe("To submit to SMEG");
    expect(await warranty(doesNot.id)).toEqual({ error: "warranty_partner_required" });
    expect(await finish((await newJob({ partnerId: joins.id, feeBeforeVisit: false })).body)).toBe("Closed"); // out of warranty

    const before = await warranty("smeg");
    await call("PATCH", "/settings/partners/smeg", { joinsSmegClaim: false });
    expect((await call("PATCH", `/jobs/${before.id}`, { reportedFault: "Still cold" })).status).toBe(200); // it stays as it is
    expect(await finish(before)).toBe("Closed");
  });
});

describe("the fee, the name and the cover period", () => {
  it("start empty, apart from the name", async () => {
    const { call } = await setup();
    expect((await call("GET", "/settings")).body).toMatchObject({ messageName: "Happy Appliances", fee: null, coverPeriod: null });
  });

  it("change what the next message reads, one at a time, and can be emptied again", async () => {
    const { call } = await setup();
    await call("PATCH", "/settings", { fee: "123.5", coverPeriod: " 7  days " });
    expect(await loadSettings(db)).toMatchObject({ messageName: "Happy Appliances", fee: "R123.50", coverPeriod: "7 days" });
    await call("PATCH", "/settings", { fee: "R456", messageName: "Another Name" });
    expect(await loadSettings(db)).toMatchObject({ messageName: "Another Name", fee: "R456", coverPeriod: "7 days" });
    await call("PATCH", "/settings", { fee: "", coverPeriod: "" });
    expect(await loadSettings(db)).toMatchObject({ fee: null, coverPeriod: null });
  });

  it("refuse what can't be right, and then save nothing", async () => {
    const { call } = await setup();
    const patch = async (body: object) => (await call("PATCH", "/settings", { fee: "123", ...body })).body;
    expect(await patch({ messageName: " " })).toEqual({ error: "message_name_required" });
    expect(await patch({ coverPeriod: "[cover period]" })).toEqual({ error: "invalid_cover_period" });
    expect(await patch({ fee: "about 500" })).toEqual({ error: "invalid_fee" });
    expect(await loadSettings(db)).toMatchObject({ messageName: "Happy Appliances", fee: null, coverPeriod: null });
  });
});

describe("the wording of the messages", () => {
  it("shows all nine, with what can be filled in", async () => {
    const { call } = await setup();
    const { messages } = (await call("GET", "/settings")).body;
    expect(messages).toHaveLength(9);
    expect(messages[2]).toEqual({ key: "booked", label: "Visit booked", to: "Person at the address", fields: ["name", "appliance", "AR number", "day", "technician"], text: MESSAGE_KINDS[2].text, original: MESSAGE_KINDS[2].text });
  });

  it("changes one message and leaves the others, line breaks and all", async () => {
    const { call } = await setup();
    const before = (await loadSettings(db)).wording;
    const res = await call("PUT", "/settings/messages/booked", { text: "Hi [name],\r\n\r\nSee you on [day]. " });
    expect(res.body.messages[2]).toMatchObject({ text: "Hi [name],\n\nSee you on [day].", original: MESSAGE_KINDS[2].text });
    expect((await loadSettings(db)).wording).toEqual({ ...before, booked: "Hi [name],\n\nSee you on [day]." });

    await call("PUT", "/settings/messages/booked", { text: null });
    expect((await loadSettings(db)).wording).toEqual(before);
  });

  it("refuses a word it can't fill in, and an unknown message", async () => {
    const { call } = await setup();
    expect((await call("PUT", "/settings/messages/booked", { text: "Hi [naam]" })).body).toEqual({ error: "unknown_field", field: "[naam]" });
    expect((await call("PUT", "/settings/messages/booked", {})).body).toEqual({ error: "wording_required" });
    expect((await call("PUT", "/settings/messages/birthday", { text: "Hi" })).status).toBe(404);
  });

  it("is in the next message that is written, together with the fee and the name", async () => {
    const { call } = await setup();
    const nandi = { id: "n", name: "Nandi Example", isCompany: false };
    const job: MessageJob = {
      number: 90001, status: "To book", applianceType: "Oven", partner: null, clientPays: true, atAddress: nandi, billing: nandi,
      planned: [], visited: false, report: null, partsNeeded: false, toOrder: false, parts: [], reason: null,
    };
    const next = async () => clientMessage("received-client", job, await loadSettings(db), DAY);
    expect(await next()).toContain("The assessment fee is [fee].");
    await call("PATCH", "/settings", { fee: "123", messageName: "Another Name" });
    await call("PUT", "/settings/messages/received-client", { text: "Hi [name], [AR number] costs [fee]." });
    expect(await next()).toBe("Hi Nandi, AR90001 costs R123.\n\nAnother Name");
  });
});
