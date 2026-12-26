import { Hono } from "hono";
import { isPhone, isSaPhone, nationalForm, normalisePhone, searchDigits } from "../domain/phone";
import type { AppContext } from "./app";
import { normaliseEmail, requireRole } from "./auth";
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

type ContactInput = Pick<Contact, "kind" | "name" | "phones" | "email" | "addresses">;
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

  return { kind, name, phones, email, addresses };
}

export async function loadContacts(db: BusinessDb, ids: string[]): Promise<Contact[]> {
  if (ids.length === 0) return [];
  const [rows, phones, addresses] = await selectByIds<
    [ContactRow[], { contact_id: string; phone: string }[], { contact_id: string; line: string; suburb: string }[]]
  >(
    db,
    ids,
    `SELECT c.id, c.kind, c.name, c.email, c.notes, o.id AS company_id, o.name AS company_name, b.contact_id IS NOT NULL AS from_bigin FROM contact c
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

  r.post("/", async (c) => {
    const input = parseInput(await c.req.json().catch(() => null));
    const id = crypto.randomUUID();
    const warnings = await duplicateWarnings(c.var.db, input, id);
    const now = c.var.deps.clock.now();
    await c.var.db.batch([
      c.var.db.prepare("INSERT INTO contact (id, business_id, kind, name, email, created_at, updated_at) VALUES (?, :business, ?, ?, ?, ?, ?)").bind(
        id, input.kind, input.name, input.email, now, now,
      ),
      ...writeStatements(c.var.db, id, input),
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
    const warnings = await duplicateWarnings(c.var.db, input, id);
    await c.var.db.batch([
      c.var.db.prepare("UPDATE contact SET kind = ?, name = ?, email = ?, updated_at = ? WHERE id = ? AND business_id = :business").bind(
        input.kind, input.name, input.email, c.var.deps.clock.now(), id,
      ),
      ...writeStatements(c.var.db, id, input),
    ]);
    await contactSaved(c, id);
    const [contact] = await loadContacts(c.var.db, [id]);
    return c.json({ contact, warnings });
  });

  return r;
}
