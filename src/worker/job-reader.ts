import { Hono } from "hono";
import { askAbout, checkAnswer, MAX_NOTE, type NoteFields } from "../domain/job-note";
import { privateNumberIn } from "../domain/private-number";
import type { AppContext } from "./app";
import { requireRole } from "./auth";
import { hasOutsideAccounts, type BusinessDb } from "./business";
import { loadContacts, phoneRow, type Contact } from "./contacts";
import { text } from "./jobs";
import { logProblem } from "./log";
import { capeTownDate } from "./my";
import { loadPartners } from "./settings";

/** Far more than the new jobs of a busy day. It stops a mistake from running up a bill. */
export const MAX_READS_A_DAY = 60;

/** What a new job is filled in with. A person checks it and saves it: nothing is saved here. */
export interface ReadNote extends NoteFields {
  /** Who already has the phone number in the message. A family or an office can share one, so there can be more than one. */
  customers: Contact[];
  payers: Contact[];
}

/**
 * Reads a pasted message for the form of a new Job (ADR 0023), under /job-reader. The text goes to the AI service and nowhere else:
 * it isn't saved, and it is never in the log.
 */
export function jobReaderRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));

  /** Whether the form shows the box to paste into. */
  r.get("/", (c) => c.json({ on: c.var.deps.features.jobReader && c.var.deps.jobReader.ready && hasOutsideAccounts(c.var.db) }));

  r.post("/read", async (c) => {
    const { db, deps } = c.var;
    const note = text(((await c.req.json().catch(() => null)) as { text?: unknown } | null)?.text);
    if (note === null) return c.json({ error: "note_required" }, 400);
    if (note.length > MAX_NOTE) return c.json({ error: "note_too_long" }, 400);
    // The one thing that never goes to an outside service, whatever somebody pastes.
    if (privateNumberIn(note)) return c.json({ error: "private_number" }, 400);
    if (!deps.jobReader.ready) return c.json({ error: "reader_not_connected" }, 409);
    // Counted before it is asked, because a failed try can cost money too.
    if ((await countRead(db, capeTownDate(deps.clock.now()))) > MAX_READS_A_DAY) return c.json({ error: "reader_limit" }, 429);

    const [partners, { results }] = await Promise.all([
      loadPartners(db),
      db.prepare("SELECT list, value FROM picklist_item WHERE list IN ('appliance_type', 'brand') AND business_id = :business ORDER BY position, value").all<{ list: string; value: string }>(),
    ]);
    const values = (list: string) => results.filter((x) => x.list === list).map((x) => x.value);
    const lists = { partners: partners.filter((p) => p.active), applianceTypes: values("appliance_type"), brands: values("brand") };

    let fields: NoteFields | null = null;
    try {
      fields = checkAnswer(await deps.jobReader.read(askAbout(note, lists)), note, lists);
    } catch (err) {
      logProblem("Reading a message for a new job", err);
    }
    if (!fields) return c.json({ error: "reader_failed" }, 502);
    const [customers, payers] = await Promise.all([withNumber(db, fields.phone), withNumber(db, fields.billingPhone)]);
    return c.json({ ...fields, customers, payers } satisfies ReadNote);
  });

  return r;
}

/** Adds one to today's count, and says how many that makes. Only the last day is kept. */
async function countRead(db: BusinessDb, day: string): Promise<number> {
  const row = await db
    .prepare("INSERT INTO job_reader_use (business_id, day, uses) VALUES (:business, ?, 1) ON CONFLICT (business_id) DO UPDATE SET uses = CASE WHEN day = excluded.day THEN uses + 1 ELSE 1 END, day = excluded.day RETURNING uses")
    .bind(day)
    .first<{ uses: number }>();
  return row!.uses;
}

async function withNumber(db: BusinessDb, phone: string | null): Promise<Contact[]> {
  if (phone === null) return [];
  const { results } = await db
    .prepare("SELECT DISTINCT c.id, c.name FROM contact c JOIN contact_phone p ON p.contact_id = c.id WHERE p.national = ? AND c.business_id = :business ORDER BY c.name, c.id LIMIT 5")
    .bind(phoneRow(phone).national)
    .all<{ id: string }>();
  return loadContacts(db, results.map((r) => r.id));
}
