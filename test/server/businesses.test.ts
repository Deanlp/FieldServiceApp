import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import type { Features } from "../../src/domain/features";
import { allBusinesses, businessDb, FIRST_BUSINESS } from "../../src/worker/business";
import { EVERY_15_MINUTES, NIGHTLY } from "../../src/worker/scheduled";
import { harness } from "../support/auth";

/** Two businesses in one database: neither may ever see or change anything of the other (#33, ADR 0010). */

const ON: Features = { warranty: true, travelKm: true, stats: true, itemSearch: true, contactPush: true, biginCopy: true, biginBackup: true, biginSwitch: true, booksLinks: true, jobReader: true, oldRecords: true };
const OTHER = "other-business";
const here = { lat: -34.5, lng: 18.5, accuracyMeters: 12 };
const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4]);
const TODAY = "2026-11-02";

type Harness = ReturnType<typeof harness>;

/** Fills one business with a record of every kind, each with the business's own word in it. */
async function fill(h: Harness, owner: string, word: string) {
  const call = async (method: string, path: string, body?: unknown, cookie = owner) => {
    const res = await h.call(method, `/api${path}`, body, cookie);
    if (res.status >= 300) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const low = word.toLowerCase();
  await call("PUT", "/settings/base-address", { baseAddress: `1 ${word} Street` });
  await call("POST", "/picklists/fault-category", { value: `${word} fault` });
  const tech = await call("POST", "/users", { name: `${word} Tech`, email: `tech@${low}.example`, role: "technician" });
  const techCookie = await h.signIn(`tech@${low}.example`);
  const { contact } = await call("POST", "/contacts", { kind: "person", name: `${word} Person`, phones: ["082 123 4567"], email: "same@home.example", addresses: [{ line: `2 ${word} Lane`, suburb: "Milkwood" }] });
  const company = (await call("POST", "/contacts", { kind: "organisation", name: `${word} Rentals` })).contact;
  await call("PATCH", "/settings", { messageName: `${word} name`, fee: "123", coverPeriod: `${word} period` });
  await call("PUT", "/settings/messages/quote", { text: `${word} wording` });
  const partner = (await call("POST", "/settings/partners", { name: `${word} Partner`, joinsSmegClaim: true })).partners.at(-1);
  const newJob = () => call("POST", "/jobs", {
    customerId: contact.id, partnerId: partner.id, warranty: true, serviceAddress: { line: `2 ${word} Lane`, suburb: "Milkwood" },
    appliance: { type: "Oven", brand: "SMEG", serialNumber: `${word}-1`, purchaseDate: "2026-01-01" }, reportedFault: `${word} oven is cold`,
  });
  const job = await newJob();
  await call("POST", `/jobs/${(await newJob()).id}/transition`, { to: "To submit to SMEG" }); // shows in the warranty overview
  const book = (jobId: string) => call("POST", `/jobs/${jobId}/visits`, { technicianId: tech.id, date: TODAY });
  const done = await book(job.id);
  const upload = async (visit: { id: string }) => {
    const id = crypto.randomUUID();
    const res = await h.callRaw("PUT", `/api/my/jobs/${job.id}/photos/${id}?kind=plate&visit=${visit.id}`, JPEG, { "content-type": "image/jpeg" }, techCookie);
    if (res.status !== 201) throw new Error(`photo: ${res.status}`);
    return id;
  };
  const photo = await upload(done);
  await call("POST", `/my/visits/${done.id}/close-out`, { result: "Parts needed", workNotes: `${word} notes`, partsNeeded: [{ partNumber: "000111", description: `${word} seal`, quantity: 1 }, { partNumber: "000112", description: `${word} hinge`, quantity: 1 }] }, techCookie);
  const started = await book(job.id);
  const waiting = await newJob();
  const planned = await book(waiting.id);
  await call("POST", `/jobs/${waiting.id}/transition`, { to: "Waiting for parts" });
  const openPhoto = await upload(started);
  const todo = (await call("POST", "/todos", { what: `${word} errand`, who: tech.id, job: job.id })).id;
  await call("POST", "/my/todos", { what: `${word} own errand` }, techCookie);
  await call("PUT", `/jobs/${job.id}/assigned`, { who: tech.id });
  const [part] = (await call("GET", `/jobs/${job.id}/parts`)) as { id: string }[];
  await call("POST", `/jobs/${job.id}/parts/move`, { from: "Needed", to: "Ordered", parts: [part!.id], supplier: `${word} Supplier` });
  await call("POST", `/jobs/${job.id}/parts/move`, { from: "Ordered", to: "Arrived" });
  const [invoice] = await call("POST", `/jobs/${job.id}/books`, { kind: "Invoice", number: `INV-${word}` });
  // A file that came from Bigin with the visit.
  const file = `file-of-${low}`;
  const { business_id } = (await env.DB.prepare("SELECT business_id FROM job WHERE id = ?").bind(job.id).first<{ business_id: string }>())!;
  await env.DB.batch([
    env.DB.prepare("INSERT INTO visit_bigin (business_id, visit_id, bigin_id, hash, copied_at) VALUES (?, ?, 'b9', 'x', 0)").bind(business_id, done.id),
    env.DB.prepare("INSERT INTO bigin_file (business_id, bigin_id, module, record_id, belongs_to, name, size_bytes, made_at, state, content_type) VALUES (?, ?, 'Events', 'b9', 'b9', ?, 3, 0, 'saved', 'application/pdf')").bind(business_id, file, `${word}.pdf`),
  ]);
  await env.PHOTOS.put(`bigin/${business_id}/files/${file}`, "pdf");
  return {
    word, owner, techCookie, jobNumber: job.number as number,
    ids: { contact: contact.id, partner: partner.id, tech: tech.id, job: job.id, done: done.id, started: started.id, planned: planned.id, photo, openPhoto, todo, part: part!.id, book: invoice.id, file } as Record<string, string>,
  };
}

async function setup(features: Partial<Features> = ON) {
  const h = harness(features);
  h.deps.zoho.items = [{ itemId: "i1", sku: "000111", name: "First seal", description: null, rate: 10, unit: "pcs" }];
  const firstOwner = await h.setupOwner("owner@first.example");
  await env.DB.batch([
    env.DB.prepare("INSERT INTO business (id, name, message_name, created_at) VALUES (?, 'Second', 'Second', 9e15)").bind(OTHER),
    env.DB.prepare("INSERT INTO picklist_item (business_id, list, value, position) VALUES (?1, 'appliance_type', 'Oven', 1), (?1, 'brand', 'SMEG', 1)").bind(OTHER),
    env.DB.prepare("INSERT INTO app_user (id, business_id, name, email, role, is_owner, created_at) VALUES ('second-owner', ?, 'Second Owner', 'owner@second.example', 'office', 1, 0)").bind(OTHER),
  ]);
  const secondOwner = await h.signIn("owner@second.example");
  const first = await fill(h, firstOwner, "First");
  const second = await fill(h, secondOwner, "Second");
  await h.call("POST", "/api/items/refresh", undefined, firstOwner);
  return { h, first, second };
}

/** Everything in the database, to show that a refused request changed nothing. */
async function everything() {
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all<{ name: string }>();
  const out: Record<string, unknown[]> = {};
  for (const { name } of results) out[name] = (await env.DB.prepare(`SELECT * FROM "${name}"`).all()).results;
  return out;
}

const NEW_PHOTO = "00000000-0000-4000-8000-000000000001";
type Who = "office" | "technician";
/** Routes that name a record: asked for with the other business's id, they answer 404. */
const BY_ID: Record<string, (id: Record<string, string>) => [who: Who, path: string, body?: object]> = {
  "GET /contacts/:id": (id) => ["office", `/contacts/${id.contact}`],
  "GET /contacts/:id/jobs": (id) => ["office", `/contacts/${id.contact}/jobs`],
  "PATCH /contacts/:id": (id) => ["office", `/contacts/${id.contact}`, { kind: "person", name: "Changed", phones: ["082 123 4567"] }],
  "GET /contacts/:id/history": (id) => ["office", `/contacts/${id.contact}/history`],
  "GET /contacts/:id/everything": (id) => ["office", `/contacts/${id.contact}/everything`],
  "DELETE /contacts/:id/everything": (id) => ["office", `/contacts/${id.contact}/everything`, { jobs: 3 }],
  "DELETE /contacts/:id": (id) => ["office", `/contacts/${id.contact}`],
  "POST /contacts/:id/merge": (id) => ["office", `/contacts/${id.contact}/merge`, { other: "missing", keep: {} }],
  "POST /contacts/:id/sync/:system": (id) => ["office", `/contacts/${id.contact}/sync/zoho-books`],
  "GET /jobs/:id": (id) => ["office", `/jobs/${id.job}`],
  "GET /jobs/:id/timeline": (id) => ["office", `/jobs/${id.job}/timeline`],
  "GET /jobs/:id/warranty": (id) => ["office", `/jobs/${id.job}/warranty`],
  "PATCH /jobs/:id/warranty": (id) => ["office", `/jobs/${id.job}/warranty`, { sparesReturned: true }],
  "PATCH /jobs/:id": (id) => ["office", `/jobs/${id.job}`, { reportedFault: "Changed", serviceAddress: { line: "Changed", suburb: "Changed" } }],
  "POST /jobs/:id/transition": (id) => ["office", `/jobs/${id.job}/transition`, { to: "Closed", reason: "Cancelled" }],
  "POST /jobs/:id/step": (id) => ["office", `/jobs/${id.job}/step`, { step: "takenToWorkshop" }],
  "POST /jobs/:id/looked": (id) => ["office", `/jobs/${id.job}/looked`],
  "POST /jobs/:id/work-here": (id) => ["office", `/jobs/${id.job}/work-here`],
  "GET /jobs/:id/messages": (id) => ["office", `/jobs/${id.job}/messages`],
  "GET /jobs/:id/messages/new": (id) => ["office", `/jobs/${id.job}/messages/new`],
  "POST /jobs/:id/messages": (id) => ["office", `/jobs/${id.job}/messages`, { kind: "booked", to: "atAddress", text: "Hi" }],
  "GET /jobs/:jobId/visits": (id) => ["office", `/jobs/${id.job}/visits`],
  "POST /jobs/:jobId/visits": (id) => ["office", `/jobs/${id.job}/visits`, { technicianId: id.tech, date: TODAY }],
  "GET /jobs/:jobId/parts": (id) => ["office", `/jobs/${id.job}/parts`],
  "POST /jobs/:jobId/parts": (id) => ["office", `/jobs/${id.job}/parts`, { description: "X" }],
  "POST /jobs/:jobId/parts/move": (id) => ["office", `/jobs/${id.job}/parts/move`, { from: "Needed", to: "Quoted" }],
  "GET /jobs/:jobId/books": (id) => ["office", `/jobs/${id.job}/books`],
  "POST /jobs/:jobId/books": (id) => ["office", `/jobs/${id.job}/books`, { kind: "Quote", number: "EST-X" }],
  "DELETE /jobs/:jobId/books/:number": (id) => ["office", `/jobs/${id.job}/books/${id.book}`],
  "PATCH /parts/:id": (id) => ["office", `/parts/${id.part}`, { supplier: "Changed" }],
  "POST /parts/:id/wrong": (id) => ["office", `/parts/${id.part}/wrong`, { note: "x" }],
  "DELETE /parts/:id": (id) => ["office", `/parts/${id.part}`],
  "PATCH /visits/:id": (id) => ["office", `/visits/${id.planned}`, { date: "2026-11-05" }],
  "POST /visits/:id/move": (id) => ["office", `/visits/${id.planned}/move`, { to: "earlier" }],
  "DELETE /visits/:id": (id) => ["office", `/visits/${id.planned}`],
  "GET /visits/:id/close-out": (id) => ["office", `/visits/${id.done}/close-out`],
  "PUT /visits/:id/close-out": (id) => ["office", `/visits/${id.done}/close-out`, { result: "Finished", workNotes: "Changed" }],
  "PATCH /visits/:id/km": (id) => ["office", `/visits/${id.done}/km`, { roundTripKm: 5 }],
  "PATCH /users/:id": (id) => ["office", `/users/${id.tech}`, { name: "Changed", active: false }],
  "POST /users/:id/sign-out": (id) => ["office", `/users/${id.tech}/sign-out`],
  "PATCH /settings/partners/:id": (id) => ["office", `/settings/partners/${id.partner}`, { name: "Changed" }],
  "GET /photos/:id": (id) => ["office", `/photos/${id.photo}`],
  "PUT /jobs/:id/assigned": (id) => ["office", `/jobs/${id.job}/assigned`, { who: null }],
  "PATCH /todos/:id": (id) => ["office", `/todos/${id.todo}`, { what: "Changed", done: true }],
  "DELETE /todos/:id": (id) => ["office", `/todos/${id.todo}`],
  "PATCH /my/todos/:id": (id) => ["technician", `/my/todos/${id.todo}`, { done: true }],
  "GET /my/jobs/:id": (id) => ["technician", `/my/jobs/${id.job}`],
  "POST /my/jobs/:id/seen-before": (id) => ["technician", `/my/jobs/${id.job}/seen-before`, { serialNumber: "000123" }],
  "GET /my/visits/:id": (id) => ["technician", `/my/visits/${id.planned}`],
  "GET /my/visits/:id/messages/new": (id) => ["technician", `/my/visits/${id.planned}/messages/new`],
  "POST /my/visits/:id/messages": (id) => ["technician", `/my/visits/${id.planned}/messages`, { kind: "on-the-way", to: "atAddress", text: "Hi" }],
  "POST /my/visits/:id/close-out": (id) => ["technician", `/my/visits/${id.started}/close-out`, { result: "Finished", workNotes: "Changed" }],
  "PUT /switch/jobs/:id": (id) => ["office", `/switch/jobs/${id.job}`, { checked: true }],
  "GET /jobs/:id/files": (id) => ["office", `/jobs/${id.job}/files`],
  "GET /jobs/:id/files/:file": (id) => ["office", `/jobs/${id.job}/files/${id.file}`],
  "GET /jobs/:id/photos": (id) => ["office", `/jobs/${id.job}/photos`],
  "PUT /jobs/:id/photos/:photo": (id) => ["office", `/jobs/${id.job}/photos/${NEW_PHOTO}?kind=plate`],
  "PATCH /jobs/:id/photos/:photo": (id) => ["office", `/jobs/${id.job}/photos/${id.photo}`, { kind: "fault" }],
  "DELETE /jobs/:id/photos/:photo": (id) => ["office", `/jobs/${id.job}/photos/${id.photo}`],
  "PUT /my/jobs/:id/photos/:photo": (id) => ["technician", `/my/jobs/${id.job}/photos/${NEW_PHOTO}?kind=plate`],
  "DELETE /my/jobs/:id/photos/:photo": (id) => ["technician", `/my/jobs/${id.job}/photos/${id.openPhoto}`],
};

/** Routes that answer with a list, a search or a sum: they hold the business's own records and none of the other's. */
const LISTS: Record<string, [who: Who, path: string][]> = {
  "GET /contacts": [["office", "/contacts?q=082"], ["office", "/contacts?q=same@home"], ["office", "/contacts?q=Person"]],
  "GET /contacts/list": [["office", "/contacts/list"], ["office", "/contacts/list?kind=organisation"], ["office", "/contacts/list?q=082"], ["office", "/contacts/list?q=Person"]],
  "GET /jobs": [["office", "/jobs"], ["office", "/jobs?open=true"], ["office", "/jobs?status=Waiting%20for%20parts"], ["office", "/jobs?q=082%20123"], ["office", "/jobs?q=Person"], ["office", "/jobs?q=Partner"]],
  "GET /parts": [["office", "/parts"], ["office", "/parts?status=Needed"]],
  "GET /schedule": [["office", `/schedule?from=${TODAY}&to=${TODAY}`]],
  "GET /technicians": [["office", "/technicians"]],
  "GET /users": [["office", "/users"]],
  "GET /picklists": [["office", "/picklists"]],
  "GET /partners": [["office", "/partners"]],
  "GET /settings": [["office", "/settings"]],
  "GET /settings/base-address": [["office", "/settings/base-address"]],
  "GET /warranty": [["office", "/warranty"]],
  "GET /stats": [["office", `/stats?from=${TODAY}&to=${TODAY}`]],
  "GET /stats/csv/:report": [["office", `/stats/csv/partners?from=${TODAY}&to=${TODAY}`]],
  "GET /todos": [["office", "/todos"]],
  "GET /staff": [["office", "/staff"]],
  "GET /my/todos": [["technician", "/my/todos"]],
  "GET /my/visits": [["technician", `/my/visits?date=${TODAY}`]],
  "GET /my/jobs": [["technician", "/my/jobs"]],
};

/** Checked in a test of their own below, or with nothing of a business in them. */
const OTHERWISE = [
  "GET /health", "GET /me", "GET /setup", "POST /setup", "POST /auth/request-code", "POST /auth/verify", "POST /auth/sign-out",
  "POST /contacts", "POST /jobs", "POST /jobs/alike", "POST /jobs/seen-before", "POST /todos", "POST /my/todos", "POST /users", "POST /picklists/:list", "PUT /settings/base-address", "PATCH /settings", "PUT /settings/messages/:key", "POST /settings/partners", "GET /items", "GET /items/status", "POST /items/refresh",
  "GET /jobs/counts", "GET /jobs/claim.xlsx", "GET /bigin-copy", "POST /bigin-copy/:action{check|step|start|stop}", "GET /job-reader", "POST /job-reader/read",
  "GET /bigin-backup", "POST /bigin-backup/:action{count|step|start|stop|retry}", "GET /bigin-backup/lists/:name", "GET /switch", "GET /switch/jobs", "POST /switch/:action{leave-out|go|back|in-bigin}",
  "GET /books-links", "POST /books-links/page", "PUT /books-links/list.xlsx", "GET /books-links/list.xlsx",
  "GET /test-records", "POST /test-records/clear", "GET /old-records", "GET /old-records/list", "PUT /old-records/years", "POST /old-records/:action{list|leave-out|approve|step}",
];

describe("two businesses in one app", () => {
  it("this test knows every route, so a new one has to be added here", () => {
    const routes = harness(ON).app.routes.filter((r) => r.method !== "ALL").map((r) => `${r.method} ${r.path.replace("/api", "")}`);
    expect([...new Set(routes)].sort()).toEqual([...Object.keys(BY_ID), ...Object.keys(LISTS), ...OTHERWISE].sort());
  });

  it("each has its own wording and its own notes in the messages", async () => {
    const { h, first, second } = await setup();
    for (const [me, them] of [[first, second], [second, first]] as const) {
      await h.call("POST", `/api/my/visits/${me.ids.started}/messages`, { kind: "on-the-way", to: "atAddress", text: `${me.word} text` }, me.techCookie);
      const read = async (path: string, cookie: string) => JSON.stringify((await h.call("GET", `/api${path}`, undefined, cookie)).body);
      const all = (await read(`/jobs/${me.ids.job}/messages`, me.owner)) + (await read(`/jobs/${me.ids.job}/messages/new`, me.owner)) + (await read(`/my/visits/${me.ids.started}/messages/new`, me.techCookie));
      for (const own of ["text", "wording", "name", "Partner", "Person", "Tech"]) expect(all).toContain(`${me.word} ${own}`);
      expect(all).not.toContain(them.word);
    }
  });

  it("answer 404 for each other's records, whatever the route, and change nothing", async () => {
    const { h, first, second } = await setup();
    const before = await everything();
    for (const [me, them] of [[first, second], [second, first]] as const) {
      for (const [route, make] of Object.entries(BY_ID)) {
        const [who, path, body] = make(them.ids);
        const isPhoto = route.startsWith("PUT") && route.endsWith("/photos/:photo");
        const cookie = who === "office" ? me.owner : me.techCookie;
        const res = await h.callRaw(route.split(" ")[0]!, `/api${path}`, isPhoto ? JPEG : body && JSON.stringify(body), { "content-type": isPhoto ? "image/jpeg" : "application/json" }, cookie);
        expect([me.word, route, res.status]).toEqual([me.word, route, 404]);
      }
      expect((await h.call("GET", `/api/photos/${them.ids.photo}`, undefined, me.techCookie)).status).toBe(404);
    }
    expect(await everything()).toEqual(before);
  });

  it("the same routes do answer for a business's own records", async () => {
    const { h, second } = await setup();
    for (const route of Object.keys(BY_ID).filter((r) => r.startsWith("GET"))) {
      const [who, path] = BY_ID[route]!(second.ids);
      const res = await h.callRaw("GET", `/api${path}`, undefined, {}, who === "office" ? second.owner : second.techCookie);
      expect([route, res.status]).toEqual([route, 200]);
    }
  });

  it("never show each other's records in a list, search or total", async () => {
    const { h, first, second } = await setup();
    for (const [me, them] of [[first, second], [second, first]] as const) {
      for (const [who, path] of Object.values(LISTS).flat()) {
        const res = await h.callRaw("GET", `/api${path}`, undefined, {}, who === "office" ? me.owner : me.techCookie);
        const text = await res.text();
        expect([path, res.status, text.includes(me.word), text.includes(them.word)]).toEqual([path, 200, true, false]);
        for (const id of Object.values(them.ids)) expect(text).not.toContain(id);
      }
      const { totals } = (await h.call("GET", `/api/stats?from=${TODAY}&to=${TODAY}`, undefined, me.owner)).body;
      expect(totals).toEqual({ jobs: 3, cancelled: 0 });
    }
  });

  it("give each other no warnings about the same phone number or email", async () => {
    const { h, first, second } = await setup();
    for (const [me, them] of [[first, second], [second, first]] as const) {
      const same = async (contact?: string) => (await h.call("POST", "/api/jobs/alike", { customerId: contact, appliance: { type: "Oven" } }, me.owner)).body as { customerName: string }[];
      expect((await same(me.ids.contact)).map((j) => j.customerName).filter((name) => !name.startsWith(me.word))).toEqual([]);
      expect(await same(me.ids.contact)).not.toEqual([]);
      expect(JSON.stringify(await same(them.ids.contact))).not.toContain(them.word);
    }
    const save = async (cookie: string) => (await h.call("POST", "/api/contacts", { kind: "person", name: "New", phones: ["082 123 4567"], email: "same@home.example" }, cookie)).body.warnings;
    expect((await save(first.owner)).map((w: any) => w.contactName)).toEqual(["First Person", "First Person"]);
    expect((await save(second.owner)).map((w: any) => w.contactName)).toEqual(["Second Person", "Second Person"]);
  });

  it("a pasted message only finds the first one's own contacts, and the other has no reading service", async () => {
    const { h, first, second } = await setup();
    const read = async (cookie: string) => {
      h.deps.reader.answers = [{ phone: "082 123 4567" }];
      return await h.call("POST", "/api/job-reader/read", { text: "Ring 082 123 4567" }, cookie);
    };
    const { body } = await read(first.owner);
    expect(body.customers.length).toBeGreaterThan(0);
    for (const c of body.customers) expect(c.name).toBe("First Person");
    expect((await read(second.owner)).status).toBe(404);
    expect((await h.call("GET", "/api/job-reader", undefined, second.owner)).body).toEqual({ on: false });
  });

  it("each count their own job numbers, and open their own job by its number", async () => {
    const { h, first, second } = await setup();
    expect([first.jobNumber, second.jobNumber]).toEqual([90001, 90001]);
    for (const me of [first, second]) expect((await h.call("GET", "/api/jobs/AR90001", undefined, me.owner)).body.id).toBe(me.ids.job);
  });

  it("never see each other's jobs for the same serial number", async () => {
    const { h, first, second } = await setup();
    await env.DB.prepare("UPDATE job SET serial_number = '0000604', model = business_id").run();
    for (const me of [first, second]) {
      for (const [path, cookie] of [["/api/jobs/seen-before", me.owner], [`/api/my/jobs/${me.ids.job}/seen-before`, me.techCookie]] as const) {
        const { body } = await h.call("POST", path, { serialNumber: "0000604", jobId: me.ids.job }, cookie);
        const business = me === first ? FIRST_BUSINESS : OTHER;
        expect(body.map((j: { appliance: { model: string } }) => j.appliance.model)).toEqual([business, business]);
      }
    }
  });

  it("can't link a new record to one of the other's", async () => {
    const { h, first, second } = await setup();
    const job = { customerId: first.ids.contact, serviceAddress: { line: "1", suburb: "" }, appliance: { type: "Oven" }, reportedFault: "x", warranty: false };
    const post = async (path: string, body: object) => (await h.call("POST", `/api${path}`, body, first.owner)).body.error;
    expect(await post("/jobs", { ...job, customerId: second.ids.contact })).toBe("customer_not_found");
    expect(await post("/jobs", { ...job, payerId: second.ids.contact })).toBe("payer_not_found");
    expect(await post("/jobs", { ...job, partnerId: second.ids.partner })).toBe("partner_not_available");
    expect(await post("/jobs", { ...job, faultCategory: "Second fault" })).toBe("unknown_fault_category");
    expect(await post("/todos", { what: "x", who: second.ids.tech })).toBe("person_required");
    expect(await post("/todos", { what: "x", who: first.ids.tech, job: second.ids.job })).toBe("job_not_found");
    expect(await post("/contacts", { kind: "person", name: "X", companyId: second.ids.contact })).toBe("company_not_found");
    expect(await post(`/contacts/${first.ids.contact}/merge`, { other: second.ids.contact, keep: { name: "X" } })).toBe("not_found");
    expect((await h.call("PUT", `/api/jobs/${first.ids.job}/assigned`, { who: second.ids.tech }, first.owner)).body.error).toBe("person_required");
    expect((await h.call("GET", `/api/todos?job=${second.ids.job}`, undefined, first.owner)).body).toEqual({ open: [], done: [] });
    expect(await post(`/jobs/${first.ids.job}/visits`, { technicianId: second.ids.tech, date: TODAY })).toBe("technician_required");
    expect((await h.call("POST", `/api/jobs/${first.ids.job}/parts/move`, { from: "Needed", to: "Quoted", parts: [second.ids.part] }, first.owner)).body.error).toBe("part_moved");
  });

  it("take the business from the sign-in, never from what the browser sends", async () => {
    const { h, first } = await setup();
    const mine = { businessId: OTHER, business_id: OTHER };
    const { contact } = (await h.call("POST", "/api/contacts?business_id=other-business", { kind: "person", name: "New", phones: ["083 000 0000"], ...mine }, first.owner, { "x-business-id": OTHER })).body;
    const user = (await h.call("POST", "/api/users", { name: "New", email: "new@first.example", role: "office", ...mine }, first.owner)).body;
    const business = async (table: string, id: string) => (await env.DB.prepare(`SELECT business_id FROM ${table} WHERE id = ?`).bind(id).first<{ business_id: string }>())!.business_id;
    expect([await business("contact", contact.id), await business("app_user", user.id)]).toEqual([FIRST_BUSINESS, FIRST_BUSINESS]);
  });

  it("an email address is one login, so the other business can't use it again", async () => {
    const { h, second } = await setup();
    expect((await h.call("POST", "/api/users", { name: "New", email: "tech@first.example", role: "technician" }, second.owner)).body).toEqual({ error: "email_taken" });
  });

  it("only the first uses the Zoho Books and Bigin accounts", async () => {
    const { h, first, second } = await setup();
    const sent = () => JSON.stringify([h.deps.calls.crm, h.deps.calls.ledger, h.deps.calls.books, h.deps.calls.archive]);
    await h.call("POST", `/api/contacts/${first.ids.contact}/sync/zoho-books`, undefined, first.owner);
    expect(sent()).toContain("First Person");
    expect((await h.call("POST", `/api/contacts/${second.ids.contact}/sync/bigin`, undefined, second.owner)).status).toBe(404);
    for (const [method, path] of [["GET", "/items?q=seal"], ["GET", "/items/status"], ["POST", "/items/refresh"], ["GET", "/bigin-copy"], ["POST", "/bigin-copy/check"], ["POST", "/bigin-copy/start"], ["GET", "/bigin-backup"], ["POST", "/bigin-backup/count"], ["GET", "/switch"], ["GET", "/switch/jobs"], ["POST", "/switch/go"], ["GET", "/books-links"], ["POST", "/books-links/page"], ["GET", "/books-links/list.xlsx"]] as const) {
      expect((await h.call(method, `/api${path}`, undefined, second.owner)).status).toBe(404);
    }
    await env.DB.prepare("INSERT INTO contact_sync (contact_id, system, status, next_attempt_at) VALUES (?, 'zoho_books', 'pending', 0)").bind(second.ids.contact).run();
    await env.DB.prepare("INSERT INTO app_setting (business_id, key, value) VALUES (?, 'bigin_copy_on', '1')").bind(OTHER).run();
    await h.scheduled(EVERY_15_MINUTES);
    await h.scheduled(NIGHTLY);
    expect(sent()).not.toContain("Second");
    expect(h.deps.calls.crm).toEqual([]);
  });

  it("travel km is worked out from each one's own base address, on schedule too", async () => {
    const { h, first, second } = await setup();
    h.deps.calls.distanceLookups.length = 0;
    await env.DB.prepare("UPDATE visit SET km_source = NULL, km_next_attempt_at = 0 WHERE id IN (?, ?)").bind(first.ids.planned, second.ids.planned).run();
    await h.scheduled(EVERY_15_MINUTES);
    expect(h.deps.calls.distanceLookups).toEqual([
      { base: "1 First Street", address: "2 First Lane, Milkwood, South Africa" },
      { base: "1 Second Street", address: "2 Second Lane, Milkwood, South Africa" },
    ]);
  });
});

describe("the database itself", () => {
  it("refuses a record without a business", async () => {
    const { results } = await env.DB.prepare(
      "SELECT m.name AS name, c.\"notnull\" AS required FROM sqlite_master m JOIN pragma_table_info(m.name) c WHERE m.type = 'table' AND c.name = 'business_id' ORDER BY m.name",
    ).all<{ name: string; required: number }>();
    expect(results.map((r) => r.name)).toEqual(["app_setting", "app_user", "bigin_backup", "bigin_backup_list", "bigin_file", "bigin_note", "bigin_run", "bigin_seen", "bigin_switch", "book_number", "clean_up", "client_message", "contact", "contact_bigin", "contact_company", "contact_event", "deleted_jobs", "job", "job_assigned", "job_bigin", "job_checked", "job_reader_use", "ledger_item", "part", "part_event", "partner", "photo", "picklist_item", "todo", "visit", "visit_before", "visit_bigin"]);
    expect(results.every((r) => r.required === 1)).toBe(true);
    await expect(env.DB.prepare("INSERT INTO contact (id, kind, name, created_at, updated_at) VALUES ('x', 'person', 'X', 0, 0)").run()).rejects.toThrow(/NOT NULL/);
    await expect(env.DB.prepare("INSERT INTO contact (id, business_id, kind, name, created_at, updated_at) VALUES ('x', 'nobody', 'person', 'X', 0, 0)").run()).rejects.toThrow(/FOREIGN KEY/);
  });

  it("refuses a link from one business to the other", async () => {
    const { first, second } = await setup();
    const link = (sql: string, ...values: unknown[]) => expect(env.DB.prepare(sql).bind(...values).run()).rejects.toThrow(/FOREIGN KEY/);
    await link("UPDATE job SET payer_id = ? WHERE id = ?", second.ids.contact, first.ids.job);
    await link("UPDATE job SET partner_id = ? WHERE id = ?", second.ids.partner, first.ids.job);
    await link("UPDATE visit SET technician_id = ? WHERE id = ?", second.ids.tech, first.ids.planned);
    await link("UPDATE visit SET job_id = ? WHERE id = ?", second.ids.job, first.ids.planned);
    await link("UPDATE part SET job_id = ? WHERE id = ?", second.ids.job, first.ids.part);
    await link("UPDATE book_number SET job_id = ? WHERE id = ?", second.ids.job, first.ids.book);
    const partEvent = "INSERT INTO part_event (id, business_id, part_id, at, by_user, status, visit_id) VALUES ('p1', ?, ?, 0, ?, 'Needed', ?)";
    await link(partEvent, FIRST_BUSINESS, second.ids.part, first.ids.tech, null);
    await link(partEvent, FIRST_BUSINESS, first.ids.part, second.ids.tech, null);
    await link(partEvent, FIRST_BUSINESS, first.ids.part, first.ids.tech, second.ids.done);
    const company = "INSERT INTO contact_company (business_id, contact_id, company_id) VALUES (?, ?, ?)";
    await link(company, FIRST_BUSINESS, first.ids.contact, second.ids.contact);
    await link(company, OTHER, first.ids.contact, second.ids.contact);
    await link("INSERT INTO contact_bigin (business_id, contact_id, module, bigin_id, hash, copied_at) VALUES (?, ?, 'Contacts', 'b1', 'x', 0)", FIRST_BUSINESS, second.ids.contact);
    await link("INSERT INTO job_bigin (business_id, job_id, bigin_id, stage, hash, copied_at) VALUES (?, ?, 'b1', 'Doing', 'x', 0)", FIRST_BUSINESS, second.ids.job);
    await link("INSERT INTO visit_bigin (business_id, visit_id, bigin_id, hash, copied_at) VALUES (?, ?, 'b1', 'x', 0)", FIRST_BUSINESS, second.ids.planned);
    await link("INSERT INTO visit_before (business_id, visit_id, technician_id, job_id, date) VALUES (?, 'gone', ?, ?, '2026-11-02')", FIRST_BUSINESS, first.ids.tech, second.ids.job);
    await link("INSERT INTO visit_before (business_id, visit_id, technician_id, job_id, date) VALUES (?, 'gone', ?, ?, '2026-11-02')", FIRST_BUSINESS, second.ids.tech, first.ids.job);
    const message = "INSERT INTO client_message (id, business_id, job_id, kind, contact_id, to_name, to_phone, text, opened_at, opened_by) VALUES ('m1', ?, ?, 'booked', ?, 'X', '+27821234567', 'Hi', 0, ?)";
    await link(message, FIRST_BUSINESS, second.ids.job, first.ids.contact, first.ids.tech);
    await link(message, FIRST_BUSINESS, first.ids.job, second.ids.contact, first.ids.tech);
    await link(message, FIRST_BUSINESS, first.ids.job, first.ids.contact, second.ids.tech);
    for (const [column, id] of [["for_user", second.ids.tech], ["made_by", second.ids.tech], ["job_id", second.ids.job]]) await link(`UPDATE todo SET ${column} = ? WHERE id = ?`, id, first.ids.todo);
    const event = "INSERT INTO contact_event (id, business_id, contact_id, at, by_user, note) VALUES ('e1', ?, ?, 0, ?, 'x')";
    await link(event, FIRST_BUSINESS, second.ids.contact, first.ids.tech);
    await link(event, FIRST_BUSINESS, first.ids.contact, second.ids.tech);
    await link("UPDATE job_assigned SET user_id = ? WHERE job_id = ?", second.ids.tech, first.ids.job);
    await link("UPDATE photo SET visit_id = ? WHERE id = ?", second.ids.done, first.ids.photo);
    await link("UPDATE photo SET job_id = ? WHERE id = ?", second.ids.job, first.ids.photo);
    await link("UPDATE photo SET added_by = ? WHERE id = ?", second.ids.tech, first.ids.photo);
  });
});

describe("businessDb", () => {
  const db = businessDb(env.DB, FIRST_BUSINESS);

  it("fills in the business after a query's own values, numbered or not", async () => {
    expect(await db.prepare("SELECT :business AS b, ? AS x, '?:business' AS t, ? AS y").bind("one", "two").first()).toEqual({ b: FIRST_BUSINESS, x: "one", t: "?:business", y: "two" });
    expect(await db.prepare("SELECT ?2 AS y, ?1 AS x, ?1 AS again, :business AS b").bind("one", "two").first()).toEqual({ y: "two", x: "one", again: "one", b: FIRST_BUSINESS });
    expect(await db.prepare("SELECT :business AS b").first()).toEqual({ b: FIRST_BUSINESS });
    const [a, b] = await db.batch([db.prepare("SELECT :business AS b"), db.prepare("SELECT ? AS x, :business AS b").bind(1)]);
    expect([a!.results, b!.results]).toEqual([[{ b: FIRST_BUSINESS }], [{ x: 1, b: FIRST_BUSINESS }]]);
  });

  it("refuses a query that forgets the business, or has the wrong number of values", () => {
    for (const sql of ["SELECT * FROM job", "UPDATE contact SET name = 'x'", "DELETE FROM visit WHERE id = ?", "INSERT INTO app_user (id) VALUES (?)", "SELECT 1 FROM photo s join visit v ON v.id = s.visit_id"]) {
      expect(() => db.prepare(sql)).toThrow(/without :business/);
    }
    expect(() => db.prepare("SELECT ? AS x, :business AS b").bind()).toThrow(/needs 1 values/);
    expect(() => businessDb(env.DB, "")).toThrow();
  });

  it("lists the businesses, first one first", async () => {
    await env.DB.prepare("INSERT INTO business (id, name, message_name, created_at) VALUES (?, 'Second', 'Second', 9e15)").bind(OTHER).run();
    expect((await allBusinesses(env.DB)).map((b) => b.businessId)).toEqual([FIRST_BUSINESS, OTHER]);
  });
});
