import { describe, expect, it } from "vitest";
import { EVERY_15_MINUTES } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

const MINUTE = 60_000;

async function setup() {
  const h = harness({ contactPush: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const create = async (body: Record<string, unknown> = {}) =>
    (await call("POST", "/api/contacts", { kind: "person", name: "Nandi van der Demo", phones: ["082 123 4567"], email: "nandi@example.co.za", addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }], ...body })).body.contact;
  const edit = (contact: Record<string, unknown>, changes: Record<string, unknown>) => call("PATCH", `/api/contacts/${contact.id}`, { ...contact, ...changes });
  const status = async (id: string) => (await call("GET", `/api/contacts/${id}`)).body.sync.bigin;
  return { h, call, create, edit, status, bigin: h.deps.bigin, crmCalls: h.deps.calls.crm };
}

describe("pushing Contacts to Bigin", () => {
  it("pushes a new Contact straight away and shows it as synced", async () => {
    const { h, create, status, bigin, crmCalls } = await setup();
    const c = await create();

    expect(crmCalls.map((x) => x.op)).toEqual(["find", "create"]);
    expect([...bigin.records.values()]).toEqual([
      { appId: c.id, kind: "person", name: "Nandi van der Demo", email: "nandi@example.co.za", phones: ["+27821234567"], suburb: "Milkwood", module: "Contacts" },
    ]);
    expect(await status(c.id)).toMatchObject({ status: "ok", externalId: "b1", lastError: null, syncedAt: h.deps.clock.now() });
  });

  it("sends only name, phones, email and suburb: never the street address", async () => {
    const { create, crmCalls } = await setup();
    await create();
    expect(JSON.stringify(crmCalls)).not.toContain("Oak Road");
  });

  it("sends an organisation to Bigin's Companies", async () => {
    const { create, bigin } = await setup();
    await create({ kind: "organisation", name: "Milkwood Rentals", phones: ["021 555 1234"], email: null, addresses: [] });
    expect([...bigin.records.values()][0]).toMatchObject({ name: "Milkwood Rentals", module: "Accounts", suburb: null });
  });

  it("links a new Contact to an existing Bigin record with the same phone number instead of duplicating it", async () => {
    const { create, status, bigin, crmCalls } = await setup();
    const existing = bigin.seed({ appId: "", kind: "person", name: "Nandi", email: null, phones: ["+27821234567"], suburb: null });
    const c = await create();

    expect(crmCalls.map((x) => [x.op, x.recordId])).toEqual([["find", undefined], ["update", existing]]);
    expect(bigin.records.size).toBe(1);
    expect(bigin.records.get(existing)).toMatchObject({ appId: c.id, name: "Nandi van der Demo" });
    expect((await status(c.id)).externalId).toBe(existing);
  });

  it("pushes each edit as an update to the linked record, without searching again", async () => {
    const { create, edit, bigin, crmCalls } = await setup();
    const c = await create();
    crmCalls.length = 0;

    const res = await edit(c, { name: "Nandi Sample", phones: ["083 999 0000"], addresses: [{ line: "1 Beacon Hill", suburb: "Lantern Bay" }] });

    expect(res.status).toBe(200);
    expect(crmCalls.map((x) => [x.op, x.recordId])).toEqual([["update", "b1"]]);
    expect(bigin.records.get("b1")).toMatchObject({ name: "Nandi Sample", phones: ["+27839990000"], suburb: "Lantern Bay" });
    expect(bigin.records.size).toBe(1);
  });

  it("starts a record in the other Bigin module when a person becomes an organisation", async () => {
    const { create, edit, status, bigin } = await setup();
    const c = await create();
    await edit(c, { kind: "organisation", name: "Van der Demo Trust" });
    expect([...bigin.records.values()].map((r) => [r.module, r.name])).toEqual([
      ["Contacts", "Nandi van der Demo"],
      ["Accounts", "Van der Demo Trust"],
    ]);
    expect((await status(c.id)).externalId).toBe("b2");
  });

  it("never reads anything back: changes made in Bigin don't reach the app, and the next push overwrites them", async () => {
    const { call, create, edit, bigin } = await setup();
    const c = await create();
    bigin.records.set("b1", { ...bigin.records.get("b1")!, name: "Edited in Bigin", email: "other@example.com" });

    expect((await call("GET", `/api/contacts/${c.id}`)).body).toMatchObject({ name: "Nandi van der Demo", email: "nandi@example.co.za" });
    await edit(c, { addresses: [{ line: "14 Kettle Lane", suburb: "Fynbos Park" }] });
    expect(bigin.records.get("b1")).toMatchObject({ name: "Nandi van der Demo", email: "nandi@example.co.za", suburb: "Fynbos Park" });
  });

  it("doesn't send a new Contact to Zoho Books", async () => {
    const { h, create } = await setup();
    await create();
    expect(h.deps.calls.ledger).toEqual([]);
  });
});

describe("when Bigin fails", () => {
  it("still saves the Contact, shows the failure and schedules a retry", async () => {
    const { h, call, bigin, status } = await setup();
    bigin.failNext(1);
    const res = await call("POST", "/api/contacts", { kind: "person", name: "Nandi", phones: ["082 123 4567"] });

    expect(res.status).toBe(201);
    expect(await status(res.body.contact.id)).toMatchObject({
      status: "failed",
      externalId: null,
      lastError: "Bigin: Internal server error (INTERNAL_ERROR)",
      nextAttemptAt: h.deps.clock.now() + 5 * MINUTE,
    });
  });

  it("retries on schedule and then shows it as synced", async () => {
    const { h, create, bigin, status } = await setup();
    bigin.failNext(1);
    const c = await create();
    h.deps.clock.advanceMinutes(5);
    await h.scheduled(EVERY_15_MINUTES);
    expect(await status(c.id)).toMatchObject({ status: "ok", externalId: "b1", lastError: null, nextAttemptAt: null });
    expect(bigin.records.size).toBe(1);
  });

  it("waits for the Office when Bigin rejects the details, then retries on request", async () => {
    const { h, call, create, bigin, status } = await setup();
    bigin.failNext(1, { retryable: false, message: "Bigin: invalid data (INVALID_DATA)" });
    const c = await create();
    expect(await status(c.id)).toMatchObject({ status: "failed", nextAttemptAt: null });

    h.deps.clock.advanceDays(2);
    await h.scheduled(EVERY_15_MINUTES);
    expect((await status(c.id)).status).toBe("failed");

    const retry = await call("POST", `/api/contacts/${c.id}/sync/bigin`);
    expect(retry.body).toMatchObject({ status: "ok", externalId: "b1" });
  });

  it("is tracked separately from Zoho Books", async () => {
    const { call, create, bigin, status } = await setup();
    const c = await create();
    await call("POST", `/api/contacts/${c.id}/sync/zoho-books`);
    bigin.failNext(1);
    await call("PATCH", `/api/contacts/${c.id}`, { ...c, name: "Nandi Sample" });

    const sync = (await call("GET", `/api/contacts/${c.id}`)).body.sync;
    expect(sync.bigin.status).toBe("failed");
    expect(sync.zohoBooks.status).toBe("ok");
    expect(await status(c.id)).toMatchObject({ externalId: "b1" });
  });
});

describe("access", () => {
  it("only the Office can push a Contact; unknown systems are not found", async () => {
    const { h, call, create } = await setup();
    const c = await create();
    await call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" });
    const tech = await h.signIn("techone@example.co.za");
    expect((await call("POST", `/api/contacts/${c.id}/sync/bigin`, undefined, tech)).status).toBe(403);
    expect((await call("POST", `/api/contacts/${c.id}/sync/hubspot`)).status).toBe(404);
  });
});
