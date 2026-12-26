import { Hono, type Context } from "hono";
import { displayPhone, isPhone, isSaPhone, nationalForm, normalisePhone, searchDigits } from "../domain/phone";
import type { AppContext } from "./app";
import { normaliseEmail, requireOwner, requireRole } from "./auth";
import type { BusinessDb } from "./business";
import { selectByIds } from "./by-ids";
import { jobsForContact } from "./jobs";
import { contactSaved, pushContact, syncStatuses, type SyncSystem } from "./contact-sync";

export interface Address {
  line: string;
  suburb: string;
}

export interface Contact {
  id: string;
  kind: "person" | "organisation";
  name: string;
  /** In +27 form, or as typed when it isn't a valid South African number. */
  phones: string[];
  email: string | null;
  addresses: Address[];
  notes: string | null;
  /** The company a person belongs to, if any. */
  company: { id: string; name: string } | null;
  /** A copy of a Bigin record is changed in Bigin until the switch (#58). */
  fromBigin: boolean;
}

export interface DuplicateWarning {
  field: "phone" | "email";
  value: string;
  contactId: string;
  contactName: string;
}

/** What somebody filled in. Notes or a company that they didn't send stay as they are. */
type ContactInput = Pick<Contact, "kind" | "name" | "phones" | "email" | "addresses"> & { notes?: string | null; companyId?: string | null };
type ContactRow = { id: string; kind: Contact["kind"]; name: string; email: string | null; notes: string | null; company_id: string | null; company_name: string | null; from_bigin: number };

class InvalidInput extends Error {
  constructor(public body: Record<string, unknown>) {
    super("invalid input");
  }
}

function parseInput(raw: unknown): ContactInput {
  const b = (raw ?? {}) as Record<string, unknown>;
  const kind = b.kind === "organisation" ? "organisation" : b.kind === "person" ? "person" : null;
  const name = typeof b.name === "string" ? b.name.trim() : "";
  const phonesIn = Array.isArray(b.phones) ? b.phones.filter((p): p is string => typeof p === "string" && p.trim() !== "") : [];
  if (!kind || !name) throw new InvalidInput({ error: "kind_and_name_required" });

  const phones: string[] = [];
  for (const p of phonesIn) {
    // A number from another country, or an old one, is saved once somebody has said that it is meant to be like that.
    const phone = normalisePhone(p) ?? (b.keepNumbers === true && p.length <= 50 ? p.trim() : null);
    if (!phone) throw new InvalidInput({ error: "invalid_phone", value: p });
    if (!phones.includes(phone)) phones.push(phone);
  }
  const email = normaliseEmail(b.email) || null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new InvalidInput({ error: "invalid_email", value: b.email });

  const addresses = (Array.isArray(b.addresses) ? b.addresses : [])
    .map((a) => ({ line: String(a?.line ?? "").trim(), suburb: String(a?.suburb ?? "").trim() }))
    .filter((a) => a.line || a.suburb);

  const input: ContactInput = { kind, name, phones, email, addresses };
  if (b.notes !== undefined) {
    input.notes = typeof b.notes === "string" ? b.notes.trim() || null : null;
    if ((input.notes?.length ?? 0) > MAX_NOTES) throw new InvalidInput({ error: "notes_too_long" });
  }
  // A company doesn't belong to another one.
  if (kind === "organisation") input.companyId = null;
  else if (b.companyId !== undefined) input.companyId = typeof b.companyId === "string" ? b.companyId : null;
  return input;
}

const MAX_NOTES = 5000;

/** The company that somebody chose, if it is one of this business. */
async function companyOf(db: BusinessDb, input: ContactInput): Promise<{ id: string; name: string } | null> {
  if (!input.companyId) return null;
  const company = await db.prepare("SELECT id, name FROM contact WHERE id = ? AND kind = 'organisation' AND business_id = :business").bind(input.companyId).first<{ id: string; name: string }>();
  if (!company) throw new InvalidInput({ error: "company_not_found" });
  return company;
}

type InWords = Pick<Contact, "name" | "phones" | "email" | "addresses" | "notes" | "company">;
const phonesInWords = (phones: string[]) => phones.map(displayPhone).join(", ");
const addressesInWords = (addresses: Address[]) => addresses.map((a) => [a.line, a.suburb].filter(Boolean).join(", ")).join("; ");

/** What is different, as the history shows it: "Email: a@home.example → not set". */
function changesInWords(was: InWords, is: InWords): string[] {
  const words = (c: InWords): Record<string, string | null> => ({
    Name: c.name, Phone: phonesInWords(c.phones), Email: c.email, Address: addressesInWords(c.addresses), Company: c.company?.name ?? null, Notes: c.notes,
  });
  const [before, after] = [words(was), words(is)];
  return Object.keys(before).filter((w) => (before[w] || null) !== (after[w] || null)).map((w) => `${w}: ${before[w] || "not set"} → ${after[w] || "not set"}`);
}

/** A line in the history of a Contact. */
const contactNote = (c: Context<AppContext>, id: string, note: string) =>
  c.var.db.prepare("INSERT INTO contact_event (id, business_id, contact_id, at, by_user, note) VALUES (?, :business, ?, ?, ?, ?)").bind(crypto.randomUUID(), id, c.var.deps.clock.now(), c.var.user.id, note);

export async function loadContacts(db: BusinessDb, ids: string[]): Promise<Contact[]> {
  if (ids.length === 0) return [];
  const [rows, phones, addresses] = await selectByIds<
    [ContactRow[], { contact_id: string; phone: string }[], { contact_id: string; line: string; suburb: string }[]]
  >(
    db,
    ids,
    `SELECT c.id, c.kind, c.name, c.email, c.notes, o.id AS company_id, o.name AS company_name, (b.contact_id IS NOT NULL AND b.here_at IS NULL) AS from_bigin FROM contact c
     LEFT JOIN contact_company l ON l.contact_id = c.id LEFT JOIN contact o ON o.id = l.company_id LEFT JOIN contact_bigin b ON b.contact_id = c.id
     WHERE c.id IN (:ids) AND c.business_id = :business`,
    "SELECT contact_id, COALESCE(e164, as_typed) AS phone FROM contact_phone WHERE contact_id IN (:ids) ORDER BY position",
    "SELECT contact_id, line, suburb FROM contact_address WHERE contact_id IN (:ids) ORDER BY position",
  );
  const byId = new Map(
    rows.map((r) => [
      r.id,
      {
        id: r.id, kind: r.kind, name: r.name, email: r.email, phones: [] as string[], addresses: [] as Address[], notes: r.notes,
        company: r.company_id === null ? null : { id: r.company_id, name: r.company_name! }, fromBigin: r.from_bigin === 1,
      } satisfies Contact,
    ]),
  );
  for (const p of phones) byId.get(p.contact_id)?.phones.push(p.phone);
  for (const a of addresses) {
    byId.get(a.contact_id)?.addresses.push({ line: a.line, suburb: a.suburb });
  }
  return ids.map((id) => byId.get(id)).filter((c): c is Contact => c !== undefined);
}

async function duplicateWarnings(db: BusinessDb, input: ContactInput, selfId: string): Promise<DuplicateWarning[]> {
  const warnings: DuplicateWarning[] = [];
  for (const phone of input.phones.filter(isPhone)) {
    const other = await db
      .prepare("SELECT c.id, c.name FROM contact_phone p JOIN contact c ON c.id = p.contact_id WHERE p.e164 = ? AND c.id != ? AND c.business_id = :business LIMIT 1")
      .bind(phone, selfId)
      .first<{ id: string; name: string }>();
    if (other) warnings.push({ field: "phone", value: phone, contactId: other.id, contactName: other.name });
  }
  if (input.email) {
    const other = await db
      .prepare("SELECT id, name FROM contact WHERE email = ? AND id != ? AND business_id = :business LIMIT 1")
      .bind(input.email, selfId)
      .first<{ id: string; name: string }>();
    if (other) warnings.push({ field: "email", value: input.email, contactId: other.id, contactName: other.name });
  }
  return warnings;
}

/** How a number is kept: a valid one in +27 form, any other as it was typed. Both can be searched by their digits. */
export function phoneRow(phone: string): { e164: string | null; asTyped: string | null; national: string } {
  const e164 = normalisePhone(phone);
  return e164 ? { e164, asTyped: null, national: isSaPhone(e164) ? nationalForm(e164) : searchDigits(e164) } : { e164: null, asTyped: phone, national: searchDigits(phone) };
}

function writeStatements(db: BusinessDb, id: string, input: ContactInput): D1PreparedStatement[] {
  return [
    ...(input.notes === undefined ? [] : [db.prepare("UPDATE contact SET notes = ? WHERE id = ? AND business_id = :business").bind(input.notes, id)]),
    ...(input.companyId === undefined ? [] : [db.prepare("DELETE FROM contact_company WHERE contact_id = ? AND business_id = :business").bind(id)]),
    ...(input.companyId ? [db.prepare("INSERT INTO contact_company (contact_id, business_id, company_id) VALUES (?, :business, ?)").bind(id, input.companyId)] : []),
    db.prepare("DELETE FROM contact_phone WHERE contact_id = ?").bind(id),
    db.prepare("DELETE FROM contact_address WHERE contact_id = ?").bind(id),
    ...input.phones.map((phone, i) => {
      const { e164, asTyped, national } = phoneRow(phone);
      return db.prepare("INSERT INTO contact_phone (contact_id, position, e164, as_typed, national) VALUES (?, ?, ?, ?, ?)").bind(id, i, e164, asTyped, national);
    }),
    ...input.addresses.map((a, i) =>
      db.prepare("INSERT INTO contact_address (contact_id, position, line, suburb) VALUES (?, ?, ?, ?)").bind(id, i, a.line, a.suburb),
    ),
  ];
}

/** The people who belong to a company. */
async function peopleOf(db: BusinessDb, companyId: string): Promise<Contact[]> {
  const { results } = await db
    .prepare("SELECT c.id FROM contact_company l JOIN contact c ON c.id = l.contact_id WHERE l.company_id = ? AND l.business_id = :business ORDER BY c.name, c.id")
    .bind(companyId)
    .all<{ id: string }>();
  return loadContacts(db, results.map((r) => r.id));
}

const PAGE = 50;

/** Office-only Contact search, create, view and edit. */
export function contactRoutes() {
  const r = new Hono<AppContext>();
  r.use(requireRole("office"));

  r.onError((err, c) => {
    if (err instanceof InvalidInput) return c.json(err.body, 400);
    throw err;
  });

  r.get("/", async (c) => {
    const q = (c.req.query("q") ?? "").trim();
    if (q.length < 2) return c.json([]);
    const db = c.var.db;
    const looksLikePhone = /^[+\d\s()\-.]+$/.test(q);
    const { results } = looksLikePhone
      ? await db
          .prepare("SELECT DISTINCT c.id FROM contact c JOIN contact_phone p ON p.contact_id = c.id WHERE p.national LIKE ? AND c.business_id = :business ORDER BY c.name LIMIT 20")
          .bind(`%${searchDigits(q)}%`)
          .all<{ id: string }>()
      : await db
          .prepare(
            `SELECT c.id FROM contact c LEFT JOIN contact_company l ON l.contact_id = c.id LEFT JOIN contact o ON o.id = l.company_id
             WHERE (c.name LIKE ?1 OR c.email LIKE ?1 OR o.name LIKE ?1) AND c.business_id = :business ORDER BY NOT (c.name LIKE ?1 OR COALESCE(c.email, '') LIKE ?1), c.name LIMIT 20`,
          )
          .bind(`%${q.replace(/[%_]/g, "")}%`)
          .all<{ id: string }>();
    return c.json(await loadContacts(db, results.map((x) => x.id)));
  });

  /** A page of the contacts or the companies, by name: `kind`, words to search for in `q`, and `page`. */
  r.get("/list", async (c) => {
    const db = c.var.db;
    const kind = c.req.query("kind") === "organisation" ? "organisation" : "person";
    const q = (c.req.query("q") ?? "").trim().slice(0, 200);
    const page = Math.min(Math.max(1, Math.trunc(Number(c.req.query("page"))) || 1), 100_000);
    const digits = /^[+\d\s()\-.]+$/.test(q) ? searchDigits(q) : "";
    const words = `%${q.replace(/[%_]/g, "")}%`;
    const where = !q ? "" : digits ? "AND EXISTS (SELECT 1 FROM contact_phone p WHERE p.contact_id = c.id AND p.national LIKE ?)" : "AND (c.name LIKE ? OR c.email LIKE ?)";
    const binds = !q ? [] : digits ? [`%${digits}%`] : [words, words];
    const [{ results }, { results: counted }] = await Promise.all([
      db
        .prepare(
          `SELECT c.id, (SELECT COUNT(*) FROM contact_company l WHERE l.company_id = c.id) AS people, (SELECT COUNT(*) FROM job j WHERE j.business_id = :business AND (j.customer_id = c.id OR j.payer_id = c.id)) AS jobs
           FROM contact c WHERE c.business_id = :business AND c.kind = '${kind}' ${where} ORDER BY c.name COLLATE NOCASE, c.id LIMIT ${PAGE + 1} OFFSET ${(page - 1) * PAGE}`,
        )
        .bind(...binds)
        .all<{ id: string; people: number; jobs: number }>(),
      db.prepare("SELECT kind, COUNT(*) AS n FROM contact WHERE business_id = :business GROUP BY kind").all<{ kind: Contact["kind"]; n: number }>(),
    ]);
    const counts = new Map(results.map((r) => [r.id, r]));
    const contacts = await loadContacts(db, results.slice(0, PAGE).map((r) => r.id));
    return c.json({
      contacts: contacts.map((x) => ({ ...x, jobs: counts.get(x.id)!.jobs, peopleCount: counts.get(x.id)!.people })),
      counts: { person: 0, organisation: 0, ...Object.fromEntries(counted.map((x) => [x.kind, x.n])) },
      page,
      more: results.length > PAGE,
    });
  });

  r.post("/", async (c) => {
    const input = parseInput(await c.req.json().catch(() => null));
    await companyOf(c.var.db, input);
    const id = crypto.randomUUID();
    const warnings = await duplicateWarnings(c.var.db, input, id);
    const now = c.var.deps.clock.now();
    await c.var.db.batch([
      c.var.db.prepare("INSERT INTO contact (id, business_id, kind, name, email, created_at, updated_at) VALUES (?, :business, ?, ?, ?, ?, ?)").bind(
        id, input.kind, input.name, input.email, now, now,
      ),
      ...writeStatements(c.var.db, id, input),
      contactNote(c, id, "Added"),
    ]);
    await contactSaved(c, id);
    const [contact] = await loadContacts(c.var.db, [id]);
    return c.json({ contact, warnings }, 201);
  });

  r.get("/:id/jobs", async (c) => {
    const jobs = await jobsForContact(c.var.db, c.req.param("id"));
    if (jobs.length === 0 && (await loadContacts(c.var.db, [c.req.param("id")])).length === 0) return c.json({ error: "not_found" }, 404);
    return c.json(jobs);
  });

  r.get("/:id", async (c) => {
    const [contact] = await loadContacts(c.var.db, [c.req.param("id")]);
    if (!contact) return c.json({ error: "not_found" }, 404);
    const people = contact.kind === "organisation" ? await peopleOf(c.var.db, contact.id) : [];
    if (!c.var.deps.features.contactPush) return c.json({ ...contact, people });
    return c.json({ ...contact, people, sync: await syncStatuses(c.var.db, contact.id) });
  });

  r.get("/:id/history", async (c) => {
    const id = c.req.param("id");
    const { results } = await c.var.db
      .prepare("SELECT e.at, u.name AS by_name, e.note FROM contact_event e JOIN app_user u ON u.id = e.by_user WHERE e.contact_id = ? AND e.business_id = :business ORDER BY e.at, e.rowid")
      .bind(id)
      .all<{ at: number; by_name: string; note: string }>();
    if (results.length === 0 && (await loadContacts(c.var.db, [id])).length === 0) return c.json({ error: "not_found" }, 404);
    return c.json(results.map((e) => ({ at: e.at, by: e.by_name, note: e.note })));
  });

  /** Only a Contact without Jobs can go. The people of a company stay, without it. */
  r.delete("/:id", async (c) => {
    const id = c.req.param("id");
    const [now] = await loadContacts(c.var.db, [id]);
    if (!now) return c.json({ error: "not_found" }, 404);
    if (now.fromBigin) return c.json({ error: "change_in_bigin" }, 409);
    const gone = await c.var.db.prepare("DELETE FROM contact WHERE id = ?1 AND business_id = :business AND NOT EXISTS (SELECT 1 FROM job WHERE business_id = :business AND (customer_id = ?1 OR payer_id = ?1)) AND NOT EXISTS (SELECT 1 FROM client_message WHERE business_id = :business AND contact_id = ?1)").bind(id).run();
    if (gone.meta.changes > 0) return c.json({ ok: true });
    // A message stays in the history of its Job, also when the Contact is no longer on it (#87).
    const onJob = await c.var.db.prepare("SELECT 1 FROM job WHERE business_id = :business AND (customer_id = ?1 OR payer_id = ?1) LIMIT 1").bind(id).first();
    return c.json({ error: onJob ? "contact_has_jobs" : "contact_has_messages" }, 409);
  });

  /**
   * Two that are the same: this one stays, with the details that somebody chose, and `other` goes. Its Jobs, messages, people and history
   * move over. It can't be undone, so only the owner does it, and the history keeps what the other one was.
   */
  r.post("/:id/merge", requireOwner, async (c) => {
    const db = c.var.db;
    const b = ((await c.req.json().catch(() => null)) ?? {}) as { other?: unknown; keep?: unknown };
    const id = c.req.param("id");
    const otherId = typeof b.other === "string" ? b.other : "";
    if (id === otherId) return c.json({ error: "same_contact" }, 400);
    const [here, other] = await Promise.all([loadContacts(db, [id]), loadContacts(db, [otherId])]).then(([a, o]) => [a[0], o[0]]);
    if (!here || !other) return c.json({ error: "not_found" }, 404);
    if (here.fromBigin || other.fromBigin) return c.json({ error: "change_in_bigin" }, 409);
    if (here.kind !== other.kind) return c.json({ error: "different_kinds" }, 400);
    const keep = parseInput({ keepNumbers: true, notes: here.notes, companyId: here.company?.id ?? null, ...(b.keep as object), kind: here.kind });
    const company = await companyOf(db, keep);
    const now = c.var.deps.clock.now();

    const moved = (role: string, column: string) =>
      db
        .prepare(
          `INSERT INTO job_event (id, job_id, at, by_user, kind, from_status, to_status, note)
           SELECT lower(hex(randomblob(16))), id, ?, ?, 'edit', status, status, ? FROM job WHERE ${column} = ? AND business_id = :business`,
        )
        .bind(now, c.var.user.id, `${role}: ${other.name} → ${keep.name}, merged as the same ${here.kind === "person" ? "person" : "company"}`, otherId);
    const lines = [
      `Merged with ${other.name}, which was: ${[phonesInWords(other.phones), other.email, addressesInWords(other.addresses), other.company?.name, other.notes].filter(Boolean).join("; ") || "nothing else"}`,
      ...changesInWords(here, { ...keep, notes: keep.notes ?? null, company }),
    ];
    await db.batch([
      moved("At the address", "customer_id"),
      moved("Billing contact", "payer_id"),
      db.prepare("UPDATE job SET customer_id = ? WHERE customer_id = ? AND business_id = :business").bind(id, otherId),
      db.prepare("UPDATE job SET payer_id = ? WHERE payer_id = ? AND business_id = :business").bind(id, otherId),
      db.prepare("UPDATE client_message SET contact_id = ? WHERE contact_id = ? AND business_id = :business").bind(id, otherId),
      db.prepare("UPDATE contact_company SET company_id = ? WHERE company_id = ? AND business_id = :business").bind(id, otherId),
      db.prepare("UPDATE contact_event SET contact_id = ?, note = ? || note WHERE contact_id = ? AND business_id = :business").bind(id, `${other.name}: `, otherId),
      db.prepare("DELETE FROM contact WHERE id = ? AND business_id = :business").bind(otherId),
      db.prepare("UPDATE contact SET name = ?, email = ?, updated_at = ? WHERE id = ? AND business_id = :business").bind(keep.name, keep.email, now, id),
      ...writeStatements(db, id, keep),
      contactNote(c, id, lines.join("\n")),
    ]);
    await contactSaved(c, id);
    return c.json((await loadContacts(db, [id]))[0]);
  });

  // Send this Contact to Zoho Books now, or retry a failed push.
  const SYSTEM_ROUTE: Record<string, SyncSystem> = { "zoho-books": "zoho_books" };
  r.post("/:id/sync/:system", async (c) => {
    const system = SYSTEM_ROUTE[c.req.param("system")];
    if (!system) return c.json({ error: "not_found" }, 404);
    const status = await pushContact(c.var.db, c.var.deps, system, c.req.param("id"), c.var.deps.clock.now());
    return status ? c.json(status) : c.json({ error: "not_found" }, 404);
  });

  r.patch("/:id", async (c) => {
    const id = c.req.param("id");
    const input = parseInput(await c.req.json().catch(() => null));
    const [now] = await loadContacts(c.var.db, [id]);
    if (!now) return c.json({ error: "not_found" }, 404);
    if (now.fromBigin) return c.json({ error: "change_in_bigin" }, 409);
    const company = input.companyId === undefined ? now.company : await companyOf(c.var.db, input);
    if (input.kind === "person" && now.kind === "organisation" && (await peopleOf(c.var.db, id)).length > 0) return c.json({ error: "company_has_people" }, 409);
    const lines = [
      ...(input.kind === now.kind ? [] : [input.kind === "person" ? "Company → person" : "Person → company"]),
      ...changesInWords(now, { ...input, notes: input.notes === undefined ? now.notes : input.notes, company }),
    ];
    const warnings = await duplicateWarnings(c.var.db, input, id);
    await c.var.db.batch([
      c.var.db.prepare("UPDATE contact SET kind = ?, name = ?, email = ?, updated_at = ? WHERE id = ? AND business_id = :business").bind(
        input.kind, input.name, input.email, c.var.deps.clock.now(), id,
      ),
      ...writeStatements(c.var.db, id, input),
      ...(lines.length ? [contactNote(c, id, lines.join("\n"))] : []),
    ]);
    await contactSaved(c, id);
    const [contact] = await loadContacts(c.var.db, [id]);
    return c.json({ contact, warnings });
  });

  return r;
}
