import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { FEATURES, type Features } from "../../src/domain/features";
import { EVERY_15_MINUTES, NIGHTLY } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

const OFF: Features = { warranty: false, travelKm: false, stats: false, itemSearch: false, contactPush: false, biginCopy: false, biginBackup: false, biginSwitch: false, booksLinks: false, jobReader: false, oldRecords: false };

async function setup(features: Partial<Features> = {}) {
  const h = harness({ ...OFF, ...features });
  const owner = await h.setupOwner();
  const call = (method: string, path: string, body?: unknown, cookie: string | undefined = owner) => h.call(method, path, body, cookie);
  const tech = (await call("POST", "/api/users", { name: "TechOne", email: "techone@example.co.za", role: "technician" })).body;
  const techCookie = await h.signIn("techone@example.co.za");
  const contact = (await call("POST", "/api/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] })).body.contact;
  const job = (
    await call("POST", "/api/jobs", {
      customerId: contact.id,
      serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" },
      warranty: true,
      partnerId: "smeg",
      appliance: { type: "Oven" },
      reportedFault: "Not heating",
    })
  ).body;
  const visit = (await call("POST", `/api/jobs/${job.id}/visits`, { technicianId: tech.id, date: "2026-11-02" })).body;
  const outsideCalls = () => ({ bigin: h.deps.calls.crm, zohoBooks: [...h.deps.calls.ledger, ...h.deps.calls.books, ...h.deps.calls.archive], maps: h.deps.calls.distanceLookups });
  return { h, owner, call, techCookie, contact, job, visit, outsideCalls };
}
const NONE = { bigin: [], zohoBooks: [], maps: [] };

type Ids = { contact: string; job: string; visit: string };
const ROUTES: Record<keyof Features, (ids: Ids) => [method: string, path: string, body?: object][]> = {
  warranty: ({ job }) => [["GET", "/warranty"], ["GET", `/jobs/${job}/warranty`], ["PATCH", `/jobs/${job}/warranty`, { sscConfirmed: true }]],
  travelKm: ({ visit }) => [["GET", "/settings/base-address"], ["PUT", "/settings/base-address", { baseAddress: "5 Beacon Hill" }], ["PATCH", `/visits/${visit}/km`, { roundTripKm: 10 }]],
  stats: () => [["GET", "/stats"], ["GET", "/stats/csv/brands"]],
  itemSearch: () => [["GET", "/items?q=seal"], ["GET", "/items/status"], ["POST", "/items/refresh"]],
  contactPush: ({ contact }) => [["POST", `/contacts/${contact}/sync/zoho-books`]],
  biginCopy: () => [["GET", "/bigin-copy"], ["POST", "/bigin-copy/check"], ["POST", "/bigin-copy/step"], ["POST", "/bigin-copy/start"], ["POST", "/bigin-copy/stop"]],
  biginBackup: () => [["GET", "/bigin-backup"], ["POST", "/bigin-backup/count"]],
  biginSwitch: ({ job }) => [["GET", "/switch"], ["GET", "/switch/jobs"], ["PUT", `/switch/jobs/${job}`, { checked: true }], ["POST", "/switch/go", { number: "AR1" }]],
  booksLinks: () => [["GET", "/books-links"], ["POST", "/books-links/page", { kind: "Quote", page: 1 }], ["PUT", "/books-links/list.xlsx"]],
  oldRecords: ({ contact }) => [["GET", "/old-records"], ["GET", "/old-records/list?kind=job"], ["PUT", "/old-records/years", { jobs: 5, photos: 2, backup: 1 }], ["POST", "/old-records/list"], ["GET", `/contacts/${contact}/everything`], ["DELETE", `/contacts/${contact}/everything`, { jobs: 1 }]],
  jobReader: () => [["POST", "/job-reader/read", { text: "The oven is cold" }]],
};
const parts = Object.keys(ROUTES) as (keyof Features)[];

describe("parts left out of the first version", () => {
  it("are all switched off in the app as it ships", () => {
    expect(FEATURES).toEqual(OFF);
  });

  it.each(parts)("%s: its routes answer 404 to everyone while it is off", async (part) => {
    const { call, techCookie, contact, job, visit, outsideCalls } = await setup();
    for (const [method, path, body] of ROUTES[part]({ contact: contact.id, job: job.id, visit: visit.id })) {
      for (const cookie of [undefined, techCookie]) {
        const res = await call(method, `/api${path}`, body, cookie);
        expect([method, path, res.status, res.body]).toEqual([method, path, 404, { error: "not_found" }]);
      }
    }
    expect(outsideCalls()).toEqual(NONE);
  });

  it.each(parts)("%s: comes back when it is switched on, by itself", async (part) => {
    const { h, owner, techCookie, contact, job, visit } = await setup({ [part]: true });
    const ids = { contact: contact.id, job: job.id, visit: visit.id };
    for (const other of parts) {
      for (const [method, path, body] of ROUTES[other](ids)) {
        const cookie = path.startsWith("/my/") ? techCookie : owner;
        const res = await h.callRaw(method, `/api${path}`, body && JSON.stringify(body), { "content-type": "application/json" }, cookie);
        expect([path, res.status === 404]).toEqual([path, other !== part]);
      }
    }
  });

  it("still ask for a sign-in first", async () => {
    const { h } = await setup();
    expect((await h.call("GET", "/api/stats")).status).toBe(401);
  });
});

describe("while they are off", () => {
  it("saving a Contact sends nothing to Bigin or Zoho Books, and queues nothing", async () => {
    const { call, contact, outsideCalls } = await setup();

    const res = await call("PATCH", `/api/contacts/${contact.id}`, { kind: "person", name: "Nandi Example-Two", phones: ["082 123 4567"] });

    expect(res.status).toBe(200);
    expect(outsideCalls()).toEqual(NONE);
    expect((await env.DB.prepare("SELECT COUNT(*) AS n FROM contact_sync").first<{ n: number }>())!.n).toBe(0);
    expect((await call("GET", `/api/contacts/${contact.id}`)).body).not.toHaveProperty("sync");
  });

  it("booking, moving a Job's address and finishing a Visit look up no km", async () => {
    const { call, techCookie, job, visit, outsideCalls } = await setup();

    await call("PATCH", `/api/jobs/${job.id}`, { serviceAddress: { line: "15 Kettle Lane", suburb: "Milkwood" } });
    const parts = [{ itemId: "i1", partNumber: "000111", description: "Seal", quantity: 1 }];
    const done = await call("POST", `/api/my/visits/${visit.id}/close-out`, { result: "Parts needed", workNotes: "Needs a seal", partsNeeded: parts, roundTripKm: 12 }, techCookie);

    expect(done.status).toBe(200);
    const [saved] = (await call("GET", `/api/jobs/${job.id}/visits`)).body;
    expect(saved.travel).toMatchObject({ roundTripKm: null, source: null, pending: false });
    expect(saved.closeOut.partsNeeded).toEqual([{ partNumber: "000111", description: "Seal", quantity: 1 }]);
    expect(outsideCalls()).toEqual(NONE);
  });

  it("the scheduled jobs call nothing outside, even with work left over from before", async () => {
    const { h, contact, visit, outsideCalls } = await setup();
    await env.DB.batch([
      env.DB.prepare("INSERT INTO contact_sync (contact_id, system, status, next_attempt_at) VALUES (?, 'bigin', 'pending', 0), (?, 'zoho_books', 'failed', 0)").bind(contact.id, contact.id),
      env.DB.prepare("INSERT INTO app_setting (business_id, key, value) VALUES ('happy-appliances', 'base_address', '5 Beacon Hill'), ('happy-appliances', 'bigin_copy_on', '1')"),
      env.DB.prepare("UPDATE visit SET km_next_attempt_at = 0 WHERE id = ?").bind(visit.id),
    ]);

    await h.scheduled(EVERY_15_MINUTES);
    await h.scheduled(NIGHTLY);

    expect(outsideCalls()).toEqual(NONE);
  });

  it("a Warranty Job can be finished without the details only the warranty section asks for", async () => {
    const { call, job } = await setup();
    const res = await call("POST", `/api/jobs/${job.id}/transition`, { to: "To submit to SMEG" });
    expect(res.status).toBe(200);
    expect(res.body.status).toBe("To submit to SMEG");
  });
});
