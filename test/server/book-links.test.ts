import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { listFile } from "../../src/domain/book-list";
import { BOOK_KINDS } from "../../src/domain/book-number";
import { LedgerError } from "../../src/worker/adapters";
import { harness } from "../support/auth";

const B = "happy-appliances";
async function setup() {
  const left = (await env.PHOTOS.list({ prefix: "zoho-books/" })).objects; // files outlive a test
  if (left.length > 0) await env.PHOTOS.delete(left.map((o) => o.key));
  const h = harness({ booksLinks: true });
  const owner = await h.setupOwner();
  const raw = (method: string, path: string, body?: unknown, cookie = owner) => h.call(method, `/api${path}`, body, cookie);
  const call = async (method: string, path: string, body?: unknown) => {
    const res = await raw(method, path, body);
    if (res.status >= 400) throw new Error(`${method} ${path}: ${res.status} ${JSON.stringify(res.body)}`);
    return res.body;
  };
  const { contact } = await call("POST", "/contacts", { kind: "person", name: "Nandi Example", phones: ["082 123 4567"] });
  /** A job as the copy from Bigin leaves it, and one that was made here has no Bigin id. */
  const job = async (number: number, biginId: string | null) => {
    const { id } = await call("POST", "/jobs", { customerId: contact.id, serviceAddress: { line: "14 Kettle Lane", suburb: "Milkwood" }, feeBeforeVisit: false, appliance: { type: "Oven" }, reportedFault: "Cold" });
    await env.DB.prepare("UPDATE job SET number = ? WHERE id = ?").bind(number, id).run();
    if (biginId) await env.DB.prepare("INSERT INTO job_bigin (job_id, business_id, bigin_id, stage, hash, copied_at) VALUES (?, ?, ?, 'Doing', '', 0)").bind(id, B, biginId).run();
    return id as string;
  };
  const one = await job(501, "b1");
  const two = await job(502, "b2");
  const books = async (id: string) => (await call("GET", `/jobs/${id}/books`)).map((n: { kind: string; number: string }) => `${n.kind} ${n.number}`);
  const history = async (id: string) => (await call("GET", `/jobs/${id}/timeline`)).filter((e: { kind: string }) => e.kind === "books").map((e: { note: string }) => e.note);
  /** Does what the screen does: every page of every kind, and then the file. */
  const run = async (save: boolean) => {
    const seen: Record<string, unknown> = {};
    let added = 0;
    for (const kind of BOOK_KINDS) {
      for (let page = 1; ; page++) {
        const got = await call("POST", "/books-links/page", { kind, page, save });
        for (const d of got.documents) seen[d.number] = d.job !== null ? `AR${d.job} by ${d.by}` : d.why;
        added += got.added;
        if (!got.more) break;
      }
    }
    return { seen, added };
  };
  return { h, owner, raw, call, job, one, two, books, history, run, zoho: h.deps.books };
}

/** Everything that the app keeps, in the database and as files. */
async function everything() {
  const { results } = await env.DB.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%' ORDER BY name").all<{ name: string }>();
  const out: Record<string, unknown> = { files: (await env.PHOTOS.list()).objects.map((o) => [o.key, o.etag]) };
  for (const { name } of results) out[name] = (await env.DB.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()).results;
  return out;
}

/** One of each way to belong to a job, and of each reason not to. */
function fill(zoho: Awaited<ReturnType<typeof setup>>["zoho"]) {
  zoho.add("Quote", "EST-000001", { biginJobId: "b1" });
  zoho.add("Quote", "EST-000002", { reference: "AR502" });
  zoho.add("Quote", "EST-000003", { biginJobId: "b1", reference: "AR502" });
  zoho.add("Invoice", "INV-000001", { biginJobId: "b1", reference: "AR501" });
  zoho.add("Invoice", "INV-000002", { biginJobId: "b9" });
  zoho.add("Invoice", "INV-000003");
  zoho.add("Invoice", "INV-000004", { biginJobId: "b2", status: "void" });
  zoho.add("Purchase order", "PO-000001", { extra: ["AR501"] });
}
const FOUND = {
  "EST-000001": "AR501 by bigin", "EST-000002": "AR502 by number", "EST-000003": "differs", "INV-000001": "AR501 by bigin", "INV-000002": "not_here",
  "INV-000003": "says_nothing", "INV-000004": "void", "PO-000001": "AR501 by number",
};

describe("a trial run", () => {
  it("says what it would do with every document, and writes nothing", async () => {
    const { zoho, run } = await setup();
    fill(zoho);
    const before = await everything();
    expect(await run(false)).toEqual({ seen: FOUND, added: 0 });
    expect(await everything()).toEqual(before);
  });

  it("says why a document is left out", async () => {
    const { zoho, call } = await setup();
    fill(zoho);
    const { documents } = await call("POST", "/books-links/page", { kind: "Quote", page: 1 });
    expect(documents[2]).toEqual({ id: "z3", kind: "Quote", number: "EST-000003", date: "2026-10-20", status: "sent", reference: "AR502", biginJobId: "b1", job: null, why: "differs", detail: "Linked to AR501 in Bigin, but it names AR502" });
  });

  it("says so when Zoho's list leaves out whether there is a link to Bigin", async () => {
    const { zoho, call } = await setup();
    zoho.add("Quote", "EST-000001", { biginJobId: undefined });
    zoho.add("Quote", "EST-000002", { biginJobId: undefined, reference: "AR501" });
    zoho.add("Purchase order", "PO-000001");
    expect(await call("POST", "/books-links/page", { kind: "Quote", page: 1 })).toMatchObject({ unsure: 2 });
    expect(await call("POST", "/books-links/page", { kind: "Purchase order", page: 1 })).toMatchObject({ unsure: 0 });
  });
});

describe("a run that saves", () => {
  it("puts the numbers on their jobs, with a line in the history, and only reads Zoho Books", async () => {
    const { h, zoho, run, books, history, one, two } = await setup();
    fill(zoho);
    const inZoho = structuredClone(zoho.documents);
    expect(await run(true)).toEqual({ seen: FOUND, added: 4 });
    expect(await books(one)).toEqual(["Quote EST-000001", "Invoice INV-000001", "Purchase order PO-000001"]);
    expect(await books(two)).toEqual(["Quote EST-000002"]);
    expect(await history(two)).toEqual(["Quote number read from Zoho Books: EST-000002"]);
    expect(zoho.documents).toEqual(inZoho);
    expect(h.deps.calls.ledger).toEqual([]);
  });

  it("changes nothing the second time", async () => {
    const { zoho, run } = await setup();
    fill(zoho);
    await run(true);
    const before = await everything();
    expect((await run(true)).added).toBe(0);
    expect(await everything()).toEqual(before);
  });

  it("follows a document that got another job or number, or became void", async () => {
    const { zoho, run, books, history, one, two } = await setup();
    const [quote, invoice, order] = [zoho.add("Quote", "EST-000001", { biginJobId: "b1" }), zoho.add("Invoice", "INV-000001", { biginJobId: "b1" }), zoho.add("Purchase order", "PO-000001", { extra: ["AR501"] })];
    await run(true);
    Object.assign(quote, { biginJobId: "b2" });
    Object.assign(invoice, { number: "INV-000009" });
    Object.assign(order, { status: "cancelled" });
    await run(true);
    expect(await books(one)).toEqual(["Invoice INV-000009"]);
    expect(await books(two)).toEqual(["Quote EST-000001"]);
    expect((await history(one)).slice(3).sort()).toEqual([
      "Invoice number read from Zoho Books: INV-000009", "Invoice number removed, as in Zoho Books: INV-000001", "Purchase order number removed, as in Zoho Books: PO-000001", "Quote number removed, as in Zoho Books: EST-000001",
    ]);
  });

  it("leaves a number that somebody typed alone, whatever Zoho Books says", async () => {
    const { zoho, call, job, run, books, two } = await setup();
    const here = await job(90001, null); // while Bigin is in use, numbers are only typed on a job that was made here
    await call("POST", `/jobs/${here}/books`, { kind: "Quote", number: "EST-000001" });
    await call("POST", `/jobs/${here}/books`, { kind: "Invoice", number: "INV-000009" });
    const quote = zoho.add("Quote", "EST-000001", { reference: "AR90001" });
    expect((await run(true)).added).toBe(0);
    Object.assign(quote, { reference: "AR502" });
    await run(true);
    expect(await books(here)).toEqual(["Quote EST-000001", "Invoice INV-000009"]);
    expect(await books(two)).toEqual(["Quote EST-000001"]);
  });

  it("keeps a number when Zoho's list stops saying whether there is a link", async () => {
    const { zoho, run, books, one } = await setup();
    const quote = zoho.add("Quote", "EST-000001", { biginJobId: "b1" });
    await run(true);
    Object.assign(quote, { biginJobId: undefined });
    await run(true);
    expect(await books(one)).toEqual(["Quote EST-000001"]);
  });

  it("reads every page", async () => {
    const { h, zoho, run } = await setup();
    zoho.pageSize = 2;
    fill(zoho);
    expect((await run(true)).seen).toEqual(FOUND);
    expect(h.deps.calls.books).toEqual([
      { kind: "Quote", page: 1 }, { kind: "Quote", page: 2 }, { kind: "Invoice", page: 1 }, { kind: "Invoice", page: 2 }, { kind: "Purchase order", page: 1 },
    ]);
  });

  it("goes on after Zoho Books was away for a moment", async () => {
    const { zoho, call, run, books, one } = await setup();
    zoho.add("Quote", "EST-000001", { biginJobId: "b1" });
    zoho.failures.push(new LedgerError("Zoho Books: Service unavailable", true));
    expect(await call("POST", "/books-links/page", { kind: "Quote", page: 1, save: true })).toEqual({ stopped: "Zoho Books: Service unavailable" });
    expect(await books(one)).toEqual([]);
    await run(true);
    expect(await books(one)).toEqual(["Quote EST-000001"]);
  });
});

describe("the full list", () => {
  it("is kept as a file that only a download hands back, and the next one takes its place", async () => {
    const { h, owner, zoho, call } = await setup();
    fill(zoho);
    expect(await call("GET", "/books-links")).toEqual({ connected: true, list: null });
    const file = listFile((await call("POST", "/books-links/page", { kind: "Quote", page: 1 })).documents);
    const put = (body: BodyInit, counts: string) => h.callRaw("PUT", `/api/books-links/list.xlsx?${counts}`, body, {}, owner);
    expect((await put(file, "documents=9&matched=1")).status).toBe(200);
    expect((await put(file, "documents=3&matched=2")).status).toBe(200);
    expect(await call("GET", "/books-links")).toMatchObject({ list: { documents: 3, matched: 2 } });
    expect((await env.PHOTOS.list({ prefix: "zoho-books/" })).objects.map((o) => o.key)).toEqual([`zoho-books/${B}/list.xlsx`]);
    const res = await h.callRaw("GET", "/api/books-links/list.xlsx", undefined, {}, owner);
    expect(res.headers.get("content-disposition")).toMatch(/^attachment; filename="zoho-books-\d{4}-\d{2}-\d{2}\.xlsx"$/);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(file);
    expect((await put("<html>", "documents=3&matched=2")).status).toBe(400);
    for (const counts of ["", "documents=1&matched=2", "documents=x&matched=0"]) expect((await put(file, counts)).status).toBe(400);
  });

  it("holds every document with its job or the reason, and nothing about money or people", async () => {
    const { zoho, call } = await setup();
    fill(zoho);
    const pages = await Promise.all(BOOK_KINDS.map((kind) => call("POST", "/books-links/page", { kind, page: 1 })));
    const text = new TextDecoder().decode(listFile(pages.flatMap((p) => p.documents)));
    for (const s of ["EST-000003", "The link and the number don't agree", "Linked to AR501 in Bigin, but it names AR502", "INV-000003", "Nothing on it says which job", "PO-000001", "By the AR number on it", "b9"]) expect(text).toContain(s);
    expect(text).not.toContain("Nandi");
  });
});

describe("asking for something else", () => {
  it("is refused, and so is everything while the app isn't connected", async () => {
    const { raw, zoho } = await setup();
    for (const body of [{}, { kind: "Bill", page: 1 }, { kind: "Quote", page: 0 }, { kind: "Quote", page: 1.5 }, { kind: "Quote", page: "1" }]) expect((await raw("POST", "/books-links/page", body)).body).toEqual({ error: "invalid_page" });
    expect((await raw("GET", "/books-links/list.xlsx")).status).toBe(404);
    zoho.ready = false;
    expect((await raw("GET", "/books-links")).body).toEqual({ connected: false, list: null });
    expect((await raw("POST", "/books-links/page", { kind: "Quote", page: 1 })).body).toEqual({ error: "not_connected" });
  });
});
