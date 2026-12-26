import { Hono } from "hono";
import { isBookKind, type BookKind } from "../domain/book-number";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import { jobNote, text, type Ctx } from "./jobs";

/** A quote, invoice or purchase order in Zoho Books. One without an id is on a part of the Job, and changes there. */
export interface BookNumber {
  id: string | null;
  kind: BookKind;
  number: string;
}

/** Routes under /jobs/:jobId/books: the numbers in Zoho Books that belong to a Job. An invoice can come after it is closed, so that doesn't matter here. */
export function jobBookRoutes() {
  const r = new Hono<AppContext>();
  r.use("/:jobId/books", requireRole("office"));
  r.use("/:jobId/books/*", requireRole("office"));

  const numbersOf = async (c: Ctx, jobId: string) => {
    const { results } = await c.var.db
      .prepare(
        `SELECT id, kind, number FROM (
           SELECT id, kind, number, rowid AS place FROM book_number WHERE job_id = ?1 AND business_id = :business
           UNION ALL
           SELECT DISTINCT NULL, 'Purchase order', order_number, 0 FROM part WHERE job_id = ?1 AND order_number IS NOT NULL AND business_id = :business
             AND order_number NOT IN (SELECT number FROM book_number WHERE job_id = ?1 AND kind = 'Purchase order')
         ) ORDER BY CASE kind WHEN 'Quote' THEN 1 WHEN 'Invoice' THEN 2 ELSE 3 END, place, number`,
      )
      .bind(jobId)
      .all<BookNumber>();
    return results;
  };
  const isThere = async (c: Ctx, jobId: string) => (await c.var.db.prepare("SELECT 1 FROM job WHERE id = ? AND business_id = :business").bind(jobId).first()) !== null;

  r.get("/:jobId/books", async (c) => {
    const jobId = c.req.param("jobId");
    return (await isThere(c, jobId)) ? c.json(await numbersOf(c, jobId)) : c.json({ error: "not_found" }, 404);
  });

  r.post("/:jobId/books", async (c) => {
    const jobId = c.req.param("jobId");
    if (!(await isThere(c, jobId))) return c.json({ error: "not_found" }, 404);
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { kind?: unknown; number?: unknown };
    const number = text(b.number);
    if (!isBookKind(b.kind)) return c.json({ error: "unknown_kind" }, 400);
    if (!number) return c.json({ error: "number_required" }, 400);
    if (number.length > 60) return c.json({ error: "too_long" }, 400);
    const [added] = await c.var.db.batch([
      c.var.db.prepare("INSERT INTO book_number (id, business_id, job_id, kind, number) VALUES (?, :business, ?, ?, ?) ON CONFLICT (job_id, kind, number) DO NOTHING").bind(crypto.randomUUID(), jobId, b.kind, number),
      jobNote(c, jobId, "books", `${b.kind} number added: ${number}`, "changes() > 0"),
    ]);
    if ((added?.meta.changes ?? 0) === 0) return c.json({ error: "already_there" }, 409);
    return c.json(await numbersOf(c, jobId), 201);
  });

  r.delete("/:jobId/books/:number", async (c) => {
    const { jobId, number: id } = c.req.param();
    const db = c.var.db;
    const now = await db.prepare("SELECT kind, number FROM book_number WHERE id = ? AND job_id = ? AND business_id = :business").bind(id, jobId).first<{ kind: string; number: string }>();
    if (!now) return c.json({ error: "not_found" }, 404);
    await db.batch([db.prepare("DELETE FROM book_number WHERE id = ? AND business_id = :business").bind(id), jobNote(c, jobId, "books", `${now.kind} number removed: ${now.number}`, "changes() > 0")]);
    return c.json(await numbersOf(c, jobId));
  });

  return r;
}
