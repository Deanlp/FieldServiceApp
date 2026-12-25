import { Hono } from "hono";
import { nationalForm, normaliseSaPhone, searchDigits } from "../domain/phone";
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
  phones: string[];
  email: string | null;
  addresses: Address[];
  isPartner: boolean;
}

export interface DuplicateWarning {
  field: "phone" | "email";
  value: string;
  contactId: string;
  contactName: string;
}

type ContactInput = Omit<Contact, "id">;
type ContactRow = { id: string; kind: Contact["kind"]; name: string; email: string | null; is_partner: number };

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
  if (!kind || !name || phonesIn.length === 0) throw new InvalidInput({ error: "kind_name_and_phone_required" });

  const phones: string[] = [];
  for (const p of phonesIn) {
    const e164 = normaliseSaPhone(p);
    if (!e164) throw new InvalidInput({ error: "invalid_phone", value: p });
    if (!phones.includes(e164)) phones.push(e164);
  }
  const email = normaliseEmail(b.email) || null;
  if (email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new InvalidInput({ error: "invalid_email", value: b.email });

  const addresses = (Array.isArray(b.addresses) ? b.addresses : [])
    .map((a) => ({ line: String(a?.line ?? "").trim(), suburb: String(a?.suburb ?? "").trim() }))
    .filter((a) => a.line || a.suburb);

  return { kind, name, phones, email, addresses, isPartner: b.isPartner === true };
}

export async function loadContacts(db: BusinessDb, ids: string[]): Promise<Contact[]> {
  if (ids.length === 0) return [];
  const [rows, phones, addresses] = await selectByIds<
    [ContactRow[], { contact_id: string; e164: string }[], { contact_id: string; line: string; suburb: string }[]]
  >(
    db,
    ids,
    "SELECT id, kind, name, email, is_partner FROM contact WHERE id IN (:ids) AND business_id = :business",
    "SELECT contact_id, e164 FROM contact_phone WHERE contact_id IN (:ids) ORDER BY position",
    "SELECT contact_id, line, suburb FROM contact_address WHERE contact_id IN (:ids) ORDER BY position",
  );
  const byId = new Map(
    rows.map((r) => [
      r.id,
      { id: r.id, kind: r.kind, name: r.name, email: r.email, isPartner: r.is_partner === 1, phones: [] as string[], addresses: [] as Address[] },
    ]),
  );
  for (const p of phones) byId.get(p.contact_id)?.phones.push(p.e164);
  for (const a of addresses) {
    byId.get(a.contact_id)?.addresses.push({ line: a.line, suburb: a.suburb });
  }
  return ids.map((id) => byId.get(id)).filter((c): c is Contact => c !== undefined);
}

async function duplicateWarnings(db: BusinessDb, input: ContactInput, selfId: string): Promise<DuplicateWarning[]> {
  const warnings: DuplicateWarning[] = [];
  for (const phone of input.phones) {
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

function writeStatements(db: BusinessDb, id: string, input: ContactInput): D1PreparedStatement[] {
  return [
    db.prepare("DELETE FROM contact_phone WHERE contact_id = ?").bind(id),
    db.prepare("DELETE FROM contact_address WHERE contact_id = ?").bind(id),
    ...input.phones.map((e164, i) =>
      db.prepare("INSERT INTO contact_phone (contact_id, position, e164, national) VALUES (?, ?, ?, ?)").bind(id, i, e164, nationalForm(e164)),
    ),
    ...input.addresses.map((a, i) =>
      db.prepare("INSERT INTO contact_address (contact_id, position, line, suburb) VALUES (?, ?, ?, ?)").bind(id, i, a.line, a.suburb),
    ),
  ];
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
    if (c.req.query("partners") === "true") {
      const { results } = await c.var.db.prepare("SELECT id FROM contact WHERE is_partner = 1 AND business_id = :business ORDER BY name").all<{ id: string }>();
      return c.json(await loadContacts(c.var.db, results.map((x) => x.id)));
    }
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
          .prepare("SELECT id FROM contact WHERE (name LIKE ?1 OR email LIKE ?1) AND business_id = :business ORDER BY name LIMIT 20")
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
      c.var.db.prepare("INSERT INTO contact (id, business_id, kind, name, email, is_partner, created_at, updated_at) VALUES (?, :business, ?, ?, ?, ?, ?, ?)").bind(
        id, input.kind, input.name, input.email, input.isPartner ? 1 : 0, now, now,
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
    if (!c.var.deps.features.contactPush) return c.json(contact);
    return c.json({ ...contact, sync: await syncStatuses(c.var.db, contact.id) });
  });

  // Send this Contact to Zoho Books or Bigin now, or retry a failed push.
  const SYSTEM_ROUTE: Record<string, SyncSystem> = { "zoho-books": "zoho_books", bigin: "bigin" };
  r.post("/:id/sync/:system", async (c) => {
    const system = SYSTEM_ROUTE[c.req.param("system")];
    if (!system) return c.json({ error: "not_found" }, 404);
    const status = await pushContact(c.var.db, c.var.deps, system, c.req.param("id"), c.var.deps.clock.now());
    return status ? c.json(status) : c.json({ error: "not_found" }, 404);
  });

  r.patch("/:id", async (c) => {
    const id = c.req.param("id");
    const input = parseInput(await c.req.json().catch(() => null));
    const exists = await c.var.db.prepare("SELECT 1 FROM contact WHERE id = ? AND business_id = :business").bind(id).first();
    if (!exists) return c.json({ error: "not_found" }, 404);
    const warnings = await duplicateWarnings(c.var.db, input, id);
    await c.var.db.batch([
      c.var.db.prepare("UPDATE contact SET kind = ?, name = ?, email = ?, is_partner = ?, updated_at = ? WHERE id = ? AND business_id = :business").bind(
        input.kind, input.name, input.email, input.isPartner ? 1 : 0, c.var.deps.clock.now(), id,
      ),
      ...writeStatements(c.var.db, id, input),
    ]);
    await contactSaved(c, id);
    const [contact] = await loadContacts(c.var.db, [id]);
    return c.json({ contact, warnings });
  });

  return r;
}
