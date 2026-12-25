import { describe, expect, it } from "vitest";
import { EVERY_15_MINUTES, NIGHTLY } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

const here = { lat: -34.5000, lng: 18.5000, accuracyMeters: 12 };
const MINUTE = 60_000;

async function setup() {
  const h = harness({ contactPush: true, itemSearch: true });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, path, body, cookie);
  const newContact = async (body: Record<string, unknown> = {}) =>
    (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"], email: "nandi@example.co.za", addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }], ...body })).body.contact;
  const sendToZoho = (id: string) => call("POST", `/api/contacts/${id}/sync/zoho-books`);
  const zohoStatus = async (id: string) => (await call("GET", `/api/contacts/${id}`)).body.sync.zohoBooks;
  const edit = (contact: Record<string, unknown>, changes: Record<string, unknown>) => call("PATCH", `/api/contacts/${contact.id}`, { ...contact, ...changes });
  return { h, owner, call, newContact, sendToZoho, zohoStatus, edit, ledger: h.deps.zoho, ledgerCalls: h.deps.calls.ledger };
}

describe("pushing a Contact to Zoho Books", () => {
  it("does not push a new Contact until it is needed", async () => {
    const { newContact, zohoStatus, ledgerCalls } = await setup();
    const c = await newContact();
    expect(ledgerCalls).toEqual([]);
    expect(await zohoStatus(c.id)).toBeNull();
  });

  it("creates the Contact in Zoho Books when sent, and shows it as synced", async () => {
    const { newContact, sendToZoho, zohoStatus, ledger, ledgerCalls, h } = await setup();
    const c = await newContact();

    const res = await sendToZoho(c.id);

    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ status: "ok", externalId: "zc_1", lastError: null, syncedAt: h.deps.clock.now() });
    expect(ledgerCalls.map((x) => x.op)).toEqual(["find", "create"]);
    expect(ledger.contacts.get("zc_1")).toMatchObject({
      appId: c.id,
      kind: "person",
      name: "Nandi Example",
      email: "nandi@example.co.za",
      phones: ["+27821234567"],
      address: { line: "14 Kettle Lane", suburb: "Milkwood" },
    });
    expect(await zohoStatus(c.id)).toMatchObject({ status: "ok", externalId: "zc_1" });
  });

  it("links to an existing Zoho contact with the same phone number instead of creating a duplicate", async () => {
    const { newContact, sendToZoho, ledger, ledgerCalls } = await setup();
    const existing = ledger.seed({ appId: "", kind: "person", name: "C Example", email: null, phones: ["+27821234567"], address: null });
    const c = await newContact({ email: null });

    const res = await sendToZoho(c.id);

    expect(res.body).toMatchObject({ status: "ok", externalId: existing });
    expect(ledgerCalls.map((x) => x.op)).toEqual(["find", "update"]);
    expect(ledger.contacts.size).toBe(1);
    expect(ledger.contacts.get(existing)!.name).toBe("Nandi Example"); // the app is master (ADR 0005)
  });

  it("links on email when no phone number matches", async () => {
    const { newContact, sendToZoho, ledger } = await setup();
    const existing = ledger.seed({ appId: "", kind: "person", name: "Nandi", email: "nandi@example.co.za", phones: ["+27215550000"], address: null });
    const c = await newContact();
    expect((await sendToZoho(c.id)).body.externalId).toBe(existing);
  });

  it("pushes later edits as updates to the linked Zoho contact, without searching again", async () => {
    const { newContact, sendToZoho, edit, ledger, ledgerCalls } = await setup();
    const c = await newContact();
    await sendToZoho(c.id);
    ledgerCalls.length = 0;

    const res = await edit(c, { name: "Nandi Example-Sample", phones: ["083 999 0000"] });

    expect(res.status).toBe(200);
    expect(ledgerCalls.map((x) => [x.op, x.contactId])).toEqual([["update", "zc_1"]]);
    expect(ledger.contacts.get("zc_1")).toMatchObject({ name: "Nandi Example-Sample", phones: ["+27839990000"] });
    expect(ledger.contacts.size).toBe(1);
  });

  it("doesn't push edits to a Contact that was never sent", async () => {
    const { newContact, edit, ledgerCalls } = await setup();
    const c = await newContact();
    await edit(c, { name: "Nandi B" });
    expect(ledgerCalls).toEqual([]);
  });

  it("sends an organisation as a business", async () => {
    const { newContact, sendToZoho, ledger } = await setup();
    const c = await newContact({ kind: "organisation", name: "Milkwood Rentals", phones: ["021 555 1234"], email: "accounts@milkwood.example" });
    await sendToZoho(c.id);
    expect(ledger.contacts.get("zc_1")).toMatchObject({ kind: "organisation", name: "Milkwood Rentals" });
  });

  it("returns 404 for a Contact that doesn't exist", async () => {
    const { sendToZoho, ledgerCalls } = await setup();
    expect((await sendToZoho("nope")).status).toBe(404);
    expect(ledgerCalls).toEqual([]);
  });
});

describe("when Zoho Books fails", () => {
  it("saves the edit anyway, shows the failure, and schedules a retry", async () => {
    const { h, newContact, sendToZoho, edit, zohoStatus, ledger } = await setup();
    const c = await newContact();
    await sendToZoho(c.id);
    ledger.failNext(1);

    const res = await edit(c, { name: "Nandi Sample" });

    expect(res.status).toBe(200);
    expect(res.body.contact.name).toBe("Nandi Sample");
    expect(await zohoStatus(c.id)).toMatchObject({
      status: "failed",
      externalId: "zc_1",
      lastError: "Zoho Books: Service unavailable",
      nextAttemptAt: h.deps.clock.now() + 5 * MINUTE,
    });
    expect(ledger.contacts.get("zc_1")!.name).toBe("Nandi Example");
  });

  it("retries on schedule once the retry is due, then shows it as synced", async () => {
    const { h, newContact, sendToZoho, zohoStatus, ledger, ledgerCalls } = await setup();
    const c = await newContact();
    ledger.failNext(1);
    await sendToZoho(c.id);
    expect((await zohoStatus(c.id)).status).toBe("failed");

    ledgerCalls.length = 0;
    await h.scheduled(EVERY_15_MINUTES);
    expect(ledgerCalls).toEqual([]); // not due yet

    h.deps.clock.advanceMinutes(5);
    await h.scheduled(EVERY_15_MINUTES);
    expect(await zohoStatus(c.id)).toMatchObject({ status: "ok", externalId: "zc_1", lastError: null, nextAttemptAt: null });
  });

  it("backs off between automatic retries, and stops after the last one", async () => {
    const { h, newContact, sendToZoho, zohoStatus, ledger } = await setup();
    const c = await newContact();
    ledger.failNext(100);
    await sendToZoho(c.id);
    const waits: (number | null)[] = [];
    for (let i = 0; i < 7; i++) {
      const s = await zohoStatus(c.id);
      waits.push(s.nextAttemptAt === null ? null : (s.nextAttemptAt - h.deps.clock.now()) / MINUTE);
      if (s.nextAttemptAt === null) break;
      h.deps.clock.advanceMinutes((s.nextAttemptAt - h.deps.clock.now()) / MINUTE);
      await h.scheduled(EVERY_15_MINUTES);
    }
    expect(waits).toEqual([5, 15, 60, 180, 720, 1440, null]);
  });

  it("doesn't retry automatically when Zoho rejects the details, but the Office can retry", async () => {
    const { h, newContact, sendToZoho, zohoStatus, ledger } = await setup();
    const c = await newContact();
    ledger.failNext(1, { retryable: false, message: "Zoho Books: The contact name already exists. (code 3062)" });
    await sendToZoho(c.id);
    expect(await zohoStatus(c.id)).toMatchObject({ status: "failed", lastError: "Zoho Books: The contact name already exists. (code 3062)", nextAttemptAt: null });

    h.deps.clock.advanceDays(2);
    await h.scheduled(EVERY_15_MINUTES);
    expect((await zohoStatus(c.id)).status).toBe("failed");

    const retry = await sendToZoho(c.id);
    expect(retry.body).toMatchObject({ status: "ok", externalId: "zc_1" });
  });
});

describe("the item list", () => {
  const ITEMS = [
    { itemId: "i1", sku: "818650277", name: "Thermocouple 450mm", description: "SMEG oven thermocouple", rate: 285.5, unit: "pcs" },
    { itemId: "i2", sku: "810930075", name: "Ignitor", description: null, rate: 120, unit: "pcs" },
    { itemId: "i3", sku: null, name: "Labour per hour", description: null, rate: 650, unit: "hrs" },
  ];

  async function withItems() {
    const s = await setup();
    s.ledger.items = ITEMS;
    await s.call("POST", "/api/items/refresh");
    const tech = (await s.call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
    const techCookie = await s.h.signIn("techone@example.co.za");
    return { ...s, tech, techCookie };
  }

  it("is copied from Zoho Books when the Office refreshes it", async () => {
    const { call, h } = await withItems();
    const status = (await call("GET", "/api/items/status")).body;
    expect(status).toEqual({ count: 3, refreshedAt: h.deps.clock.now(), lastError: null });
  });

  it("refreshes nightly on schedule, dropping items no longer in Zoho", async () => {
    const { h, call, ledger } = await withItems();
    ledger.items = [ITEMS[0]!];
    h.deps.clock.advanceDays(1);
    await h.scheduled(EVERY_15_MINUTES);
    expect((await call("GET", "/api/items/status")).body.count).toBe(3);
    await h.scheduled(NIGHTLY);
    expect((await call("GET", "/api/items/status")).body).toMatchObject({ count: 1, refreshedAt: h.deps.clock.now() });
  });

  it("keeps the old copy and shows the error when a refresh fails", async () => {
    const { call, ledger } = await withItems();
    ledger.failNext(1);
    const res = await call("POST", "/api/items/refresh");
    expect(res.body).toMatchObject({ count: 3, lastError: "Zoho Books: Service unavailable" });
  });

  it("is searched by part number or description, with prices for the Office", async () => {
    const { call } = await withItems();
    expect((await call("GET", "/api/items?q=8186")).body).toEqual([{ itemId: "i1", partNumber: "818650277", description: "Thermocouple 450mm", unit: "pcs", rate: 285.5 }]);
    expect((await call("GET", "/api/items?q=smeg oven")).body.map((i: { itemId: string }) => i.itemId)).toEqual(["i1"]);
    expect((await call("GET", "/api/items?q=labour")).body[0]).toMatchObject({ itemId: "i3", partNumber: "Labour per hour" });
    expect((await call("GET", "/api/items?q=i")).body).toEqual([]);
  });

  it("never shows prices to a Technician", async () => {
    const { call, techCookie } = await withItems();
    const res = await call("GET", "/api/items?q=ignitor", undefined, techCookie);
    expect(res.status).toBe(200);
    expect(res.body).toEqual([{ itemId: "i2", partNumber: "810930075", description: "Ignitor", unit: "pcs" }]);
  });

  it("can only be refreshed by the Office", async () => {
    const { call, techCookie } = await withItems();
    expect((await call("POST", "/api/items/refresh", undefined, techCookie)).status).toBe(403);
    expect((await call("GET", "/api/items/status", undefined, techCookie)).status).toBe(403);
  });

  it("prices parts used at close-out for the Office, and keeps prices from the Technician", async () => {
    const { call, tech, techCookie } = await withItems();
    const customer = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
    const job = (
      await call("POST", "/api/jobs", {
        customerId: customer.id,
        serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
        leadChannel: "Repeat",
        warranty: false,
        feeBeforeVisit: false,
        appliance: { type: "Oven" },
        reportedFault: "Not heating",
      })
    ).body;
    const visit = (await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: tech.id, date: "2026-11-02", startTime: "08:00" })).body.visit;
    await call("POST", `/api/my/visits/${visit.id}/status`, { to: "On my way", location: here }, techCookie);
    await call("POST", `/api/my/visits/${visit.id}/status`, { to: "On site", location: here }, techCookie);

    const done = await call(
      "POST",
      `/api/my/visits/${visit.id}/close-out`,
      {
        workNotes: "Replaced thermocouple",
        location: here,
        partsUsed: [
          { itemId: "i1", partNumber: "818650277", description: "Thermocouple 450mm", quantity: 1 },
          { partNumber: "X-1", description: "Typed-in part", quantity: 2 },
          { itemId: "gone", partNumber: "Z-9", description: "No longer listed", quantity: 1 },
        ],
      },
      techCookie,
    );
    expect(done.status).toBe(200);

    const office = (await call("GET", `/api/jobs/${job.id}/visits`)).body[0].closeOut.partsUsed;
    expect(office).toEqual([
      { itemId: "i1", partNumber: "818650277", description: "Thermocouple 450mm", quantity: 1, unitPrice: 285.5 },
      { partNumber: "X-1", description: "Typed-in part", quantity: 2 },
      { partNumber: "Z-9", description: "No longer listed", quantity: 1 },
    ]);

    const techView = JSON.stringify((await call("GET", `/api/my/visits/${visit.id}`, undefined, techCookie)).body);
    expect(techView).not.toContain("285.5");
    expect(techView).not.toMatch(/unitPrice|rate/);
  });
});

describe("access", () => {
  it("only the Office can send a Contact to Zoho Books", async () => {
    const { call, h, newContact } = await setup();
    const c = await newContact();
    await call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" });
    const tech = await h.signIn("techone@example.co.za");
    expect((await call("POST", `/api/contacts/${c.id}/sync/zoho-books`, undefined, tech)).status).toBe(403);
  });
});
