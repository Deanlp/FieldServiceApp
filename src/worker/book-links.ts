import { Hono } from "hono";
import { jobNumbersIn, linkOf, type BookDocument, type Link, type LinkedJob } from "../domain/book-link";
import { listed } from "../domain/book-list";
import { isBookKind } from "../domain/book-number";
import { OutsideSystemError } from "./adapters";
import type { AppContext } from "./app";
import { requireOwner } from "./auth";
import type { BusinessDb } from "./business";
import type { Ctx } from "./jobs";
import { capeTownDate } from "./my";

/**
 * Reads the quotes, invoices and purchase orders in Zoho Books once, and puts their numbers on the Job they belong to (#56, ADR 0028).
 * Zoho Books is only read, and nothing about money is asked for or kept.
 *
 * The screen asks for one page after the other. A trial answers what each page would do and saves nothing, so what it found is only on
 * that screen. A run that saves does the same and puts the numbers on the Jobs. At its end the screen sends the full list to keep.
 */

/** Zoho's list says nothing at all about Bigin for this one, so a link may be missed. A purchase order never has one. */
const isUnsure = (d: BookDocument) => d.kind !== "Purchase order" && d.biginJobId === undefined;

/** In the private storage where the photos are. The browser makes the file, so it is only ever handed back as a download. */
export const listKey = (db: BusinessDb) => `zoho-books/${db.businessId}/list.xlsx`;
const EXCEL = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet";
const MAX_LIST_BYTES = 25 * 1024 * 1024;

async function jobsFor(db: BusinessDb, docs: BookDocument[]) {
  const columns = "SELECT j.id, j.number, b.bigin_id AS biginId FROM job j LEFT JOIN job_bigin b ON b.job_id = j.id WHERE j.business_id = :business AND";
  const [byId, byNumber] = (await db.batch([
    db.prepare(`${columns} b.bigin_id IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(docs.flatMap((d) => d.biginJobId ?? []))),
    db.prepare(`${columns} j.number IN (SELECT value FROM json_each(?))`).bind(JSON.stringify(docs.flatMap((d) => jobNumbersIn([d.reference, ...d.extra])))),
  ])) as [D1Result<LinkedJob>, D1Result<LinkedJob>];
  const ids = new Map(byId.results.map((j) => [j.biginId, j]));
  const numbers = new Map(byNumber.results.map((j) => [j.number, j]));
  return { byBiginId: (id: string) => ids.get(id), byNumber: (n: number) => numbers.get(n) };
}

/** Puts the numbers of one page on their Jobs, with a line in the history of each. The same page twice changes nothing the second time. */
async function save(c: Ctx, docs: BookDocument[], links: Link[]): Promise<number> {
  const db = c.var.db;
  const page = JSON.stringify(
    docs.flatMap((d, i) => {
      const jobId = links[i]!.job?.id ?? null;
      // Where Zoho's list left out whether there is a link to Bigin, a number that was read before stays.
      return jobId === null && isUnsure(d) ? [] : { kind: d.kind, zohoId: d.id, number: d.number, jobId, id: crypto.randomUUID(), addedId: crypto.randomUUID(), goneId: crypto.randomUUID() };
    }),
  );
  const note = (id: string, words: string, from: string) =>
    `INSERT INTO job_event (id, job_id, at, by_user, from_status, to_status, note, kind)
     SELECT ${id}, j.id, ?, ?, j.status, j.status, n.kind || ' number ${words}: ' || n.number, 'books' FROM ${from}`;
  // A number that was read before, from a document that has another job, another number or no job now.
  const moved = "n.kind = value->>'kind' AND n.zoho_id = value->>'zohoId' AND (n.job_id IS NOT value->>'jobId' OR n.number != value->>'number')";
  const now = c.var.deps.clock.now();
  const [, , added] = await db.batch([
    db.prepare(note("value->>'goneId'", "removed, as in Zoho Books", `json_each(?) JOIN book_number n ON ${moved} JOIN job j ON j.id = n.job_id WHERE n.business_id = :business`)).bind(now, c.var.user.id, page),
    db.prepare(`DELETE FROM book_number AS n WHERE business_id = :business AND EXISTS (SELECT 1 FROM json_each(?) WHERE ${moved})`).bind(page),
    db
      .prepare(
        `INSERT INTO book_number (id, business_id, job_id, kind, number, zoho_id)
         SELECT value->>'id', :business, value->>'jobId', value->>'kind', value->>'number', value->>'zohoId' FROM json_each(?) WHERE value->>'jobId' IS NOT NULL
         ON CONFLICT DO NOTHING`,
      )
      .bind(page),
    db.prepare(note("value->>'addedId'", "read from Zoho Books", "json_each(?) JOIN book_number n ON n.id = value->>'id' JOIN job j ON j.id = n.job_id WHERE n.business_id = :business")).bind(now, c.var.user.id, page),
  ]);
  return added!.meta.changes;
}

export function bookLinkRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireOwner);

  /** Whether Zoho Books can be read, and the list of the last run that saved. */
  r.get("/", async (c) => {
    const file = await c.env.PHOTOS.head(listKey(c.var.db));
    return c.json({ connected: c.var.deps.booksReader.ready, list: file && { savedAt: file.uploaded.getTime(), documents: Number(file.customMetadata?.documents), matched: Number(file.customMetadata?.matched) } });
  });

  /** One page of one kind. Without `save` it is a trial, which writes nothing at all. */
  r.post("/page", async (c) => {
    const { db, deps } = c.var;
    const { kind, page, save: saves } = ((await c.req.json().catch(() => null)) ?? {}) as { kind?: unknown; page?: unknown; save?: unknown };
    if (!isBookKind(kind) || !Number.isInteger(page) || (page as number) < 1 || (page as number) > 1000) return c.json({ error: "invalid_page" }, 400);
    if (!deps.booksReader.ready) return c.json({ error: "not_connected" }, 409);
    let read;
    try {
      read = await deps.booksReader.page(kind, page as number);
    } catch (e) {
      if (!(e instanceof OutsideSystemError)) throw e;
      return c.json({ stopped: e.message.slice(0, 300) });
    }
    const docs = read.documents;
    const jobs = await jobsFor(db, docs);
    const links = docs.map((d) => linkOf(d, jobs.byBiginId, jobs.byNumber));
    const added = saves === true ? await save(c as unknown as Ctx, docs, links) : 0;
    return c.json({ more: read.more, added, unsure: docs.filter(isUnsure).length, documents: docs.map((d, i) => listed(d, links[i]!)) });
  });

  /** Keeps the full list of a run that saved, in the place of the one before. */
  r.put("/list.xlsx", async (c) => {
    const [documents, matched] = [Number(c.req.query("documents")), Number(c.req.query("matched"))];
    if (!Number.isInteger(documents) || !Number.isInteger(matched) || matched < 0 || documents < matched) return c.json({ error: "invalid_count" }, 400);
    if (Number(c.req.header("content-length") ?? 0) > MAX_LIST_BYTES) return c.json({ error: "list_too_large" }, 413);
    const bytes = new Uint8Array(await c.req.arrayBuffer());
    if (bytes.length > MAX_LIST_BYTES) return c.json({ error: "list_too_large" }, 413);
    if (String.fromCharCode(...bytes.subarray(0, 4)) !== "PK\u0003\u0004") return c.json({ error: "not_a_list" }, 400);
    await c.env.PHOTOS.put(listKey(c.var.db), bytes, { customMetadata: { documents: String(documents), matched: String(matched) } });
    return c.json({ ok: true });
  });

  r.get("/list.xlsx", async (c) => {
    const file = await c.env.PHOTOS.get(listKey(c.var.db));
    if (!file) return c.json({ error: "not_found" }, 404);
    return new Response(file.body, {
      headers: {
        "content-type": EXCEL,
        "content-disposition": `attachment; filename="zoho-books-${capeTownDate(file.uploaded.getTime())}.xlsx"`,
      },
    });
  });

  return r;
}
