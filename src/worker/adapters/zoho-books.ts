import type { BookDocument } from "../../domain/book-link";
import type { BookKind } from "../../domain/book-number";
import { nationalForm } from "../../domain/phone";
import { LedgerError, type BooksReader, type Ledger, type LedgerContact, type LedgerContactRef, type LedgerItem } from "./index";
import { sendJson, zohoOAuth, type AccessToken, type TokenStore, type ZohoOAuthConfig } from "./zoho-oauth";

/**
 * The real Ledger adapter: Zoho Books API v3 with a Self Client refresh token
 * (docs/research/zoho-books-api.md §2). Secrets come from Worker secrets only.
 */
export interface ZohoBooksConfig extends ZohoOAuthConfig {
  organizationId: string;
}

export type { AccessToken, TokenStore };

const MAX_ITEM_PAGES = 50;

type ZohoBody = { code?: number; message?: string; [k: string]: unknown };
type ZohoPerson = { contact_person_id: string; is_primary_contact?: boolean };

function splitName(name: string) {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return { first_name: parts[0]!, last_name: "" };
  return { first_name: parts.slice(0, -1).join(" "), last_name: parts[parts.length - 1]! };
}

/** Contact-level fields. Contact persons are written separately so an update can never drop the ledger's other people. */
function contactFields(c: LedgerContact) {
  return {
    contact_name: c.name,
    contact_type: "customer",
    customer_sub_type: c.kind === "person" ? "individual" : "business",
    ...(c.kind === "organisation" ? { company_name: c.name } : {}),
    ...(c.address ? { billing_address: { address: c.address.line, street2: c.address.suburb, country: "South Africa" } } : {}),
  };
}

/** The primary contact person: the person themself, or (for an organisation) its main phone and email. */
function personFields(c: LedgerContact) {
  return {
    ...(c.kind === "person" ? splitName(c.name) : {}),
    email: c.email ?? "",
    phone: c.phones[0] ?? "",
    mobile: c.phones[1] ?? "",
  };
}

type Options = { fetch?: typeof fetch; now?: () => number };

/** One way to call Zoho Books, with a token that is refreshed when it has to be. */
function caller(config: ZohoBooksConfig, store: TokenStore, opts: Options) {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? (() => Date.now());

  const fail = (message: string, retryable: boolean) => new LedgerError(message, retryable);
  const send = (url: string, init: RequestInit) => sendJson(doFetch, url, init, fail, "Zoho Books") as Promise<{ status: number; body: ZohoBody }>;
  const oauth = zohoOAuth(config, store, { fetch: doFetch, now, service: "Zoho Books", fail });
  const token = () => oauth.token();

  return async function call(method: string, path: string, opts: { query?: Record<string, string>; json?: unknown } = {}): Promise<ZohoBody> {
    for (let attempt = 0; ; attempt++) {
      const t = await token();
      const qs = new URLSearchParams({ organization_id: config.organizationId, ...opts.query });
      const { status, body } = await send(`${t.apiDomain}/books/v3${path}?${qs}`, {
        method,
        headers: {
          authorization: `Zoho-oauthtoken ${t.accessToken}`,
          ...(opts.json === undefined ? {} : { "content-type": "application/json" }),
        },
        body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
      });
      if (status === 401 && attempt === 0) {
        await oauth.invalidate(); // token revoked or expired early: refresh once and retry
        continue;
      }
      if (status >= 200 && status < 300 && (body.code === undefined || body.code === 0)) return body;
      const message = typeof body.message === "string" ? body.message : `HTTP ${status}`;
      throw new LedgerError(`Zoho Books: ${message}${typeof body.code === "number" ? ` (code ${body.code})` : ""}`, status === 429 || status >= 500);
    }
  };
}

export function zohoBooksLedger(config: ZohoBooksConfig, store: TokenStore, opts: Options = {}): Ledger {
  const call = caller(config, store, opts);

  async function primaryPersonId(contactId: string): Promise<string | null> {
    const body = await call("GET", `/contacts/${encodeURIComponent(contactId)}`);
    const persons = ((body.contact as { contact_persons?: ZohoPerson[] } | undefined)?.contact_persons ?? []);
    return (persons.find((p) => p.is_primary_contact) ?? persons[0])?.contact_person_id ?? null;
  }

  return {
    async findContact({ phones, email }) {
      // Zoho matches phone and email on the primary contact person only, as plain strings,
      // so try both the E.164 and the national form of each number.
      const tries: Record<string, string>[] = [];
      for (const p of phones) tries.push({ phone: p }, { phone: nationalForm(p) });
      if (email) tries.push({ email });
      for (const query of tries) {
        const body = await call("GET", "/contacts", { query: { ...query, contact_type: "customer" } });
        const first = (body.contacts as { contact_id: string }[] | undefined)?.[0];
        if (first) return first.contact_id;
      }
      return null;
    },

    async createContact(c) {
      const body = await call("POST", "/contacts", {
        json: { ...contactFields(c), contact_persons: [{ ...personFields(c), is_primary_contact: true }] },
      });
      const contact = body.contact as { contact_id: string; contact_persons?: ZohoPerson[] };
      const person = contact.contact_persons?.find((p) => p.is_primary_contact) ?? contact.contact_persons?.[0];
      return { contactId: contact.contact_id, personId: person?.contact_person_id ?? null };
    },

    async updateContact(ref: LedgerContactRef, c: LedgerContact) {
      await call("PUT", `/contacts/${encodeURIComponent(ref.contactId)}`, { json: contactFields(c) });
      let personId = ref.personId ?? (await primaryPersonId(ref.contactId));
      if (personId) {
        await call("PUT", `/contacts/contactpersons/${encodeURIComponent(personId)}`, { json: { contact_id: ref.contactId, ...personFields(c) } });
      } else {
        const body = await call("POST", "/contacts/contactpersons", { json: { contact_id: ref.contactId, ...personFields(c) } });
        personId = (body.contact_person as ZohoPerson | undefined)?.contact_person_id ?? null;
        if (personId) await call("POST", `/contacts/contactpersons/${encodeURIComponent(personId)}/primary`);
      }
      return { contactId: ref.contactId, personId };
    },

    async listItems() {
      const items: LedgerItem[] = [];
      for (let page = 1; page <= MAX_ITEM_PAGES; page++) {
        const body = await call("GET", "/items", { query: { page: String(page), per_page: "200", filter_by: "Status.Active" } });
        for (const i of (body.items as Record<string, unknown>[] | undefined) ?? []) {
          items.push({
            itemId: String(i.item_id),
            sku: typeof i.sku === "string" && i.sku.trim() ? i.sku.trim() : null,
            name: String(i.name ?? "").trim(),
            description: typeof i.description === "string" && i.description.trim() ? i.description.trim() : null,
            rate: typeof i.rate === "number" ? i.rate : Number(i.rate) || 0,
            unit: typeof i.unit === "string" && i.unit.trim() ? i.unit.trim() : null,
          });
        }
        if (!(body.page_context as { has_more_page?: boolean } | undefined)?.has_more_page) break;
      }
      return items;
    },
  };
}

/** Where Zoho Books keeps each kind, and what it calls the id and the number there. */
const LISTS: Record<BookKind, { path: string; id: string; number: string }> = {
  Quote: { path: "estimates", id: "estimate_id", number: "estimate_number" },
  Invoice: { path: "invoices", id: "invoice_id", number: "invoice_number" },
  "Purchase order": { path: "purchaseorders", id: "purchaseorder_id", number: "purchaseorder_number" },
};
const words = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/** Zoho gives a document's extra fields as a list, as `cf_…` fields of its own, or both. */
function extraFields(row: Record<string, unknown>): string[] {
  const listed = Array.isArray(row.custom_fields) ? (row.custom_fields as { value?: unknown }[]).map((f) => words(f?.value)) : [];
  const own = Object.entries(row).flatMap(([key, value]) => (key.startsWith("cf_") ? [words(value)] : []));
  return [...new Set([...listed, ...own])].filter(Boolean);
}

/**
 * Reads quotes, invoices and purchase orders from Zoho Books, and only reads: every call here is a GET, and the key needs no right to
 * change anything (README, "Connect Zoho Books to read it"). Amounts, names and bank details that Zoho sends along are dropped here.
 */
export function zohoBooksReader(config: ZohoBooksConfig, store: TokenStore, opts: Options = {}): BooksReader {
  const call = caller(config, store, opts);
  return {
    ready: true,
    async page(kind, page) {
      const list = LISTS[kind];
      const body = await call("GET", `/${list.path}`, { query: { page: String(page), per_page: "200", sort_column: "created_time", filter_by: "Status.All" } });
      const rows = (body[list.path] as Record<string, unknown>[] | undefined) ?? [];
      const documents = rows.map((row): BookDocument => ({
        id: words(row[list.id]),
        kind,
        number: words(row[list.number]),
        date: /^\d{4}-\d{2}-\d{2}$/.test(words(row.date)) ? words(row.date) : null,
        status: words(row.status),
        reference: words(row.reference_number),
        extra: kind === "Purchase order" ? extraFields(row) : [],
        biginJobId: "zcrm_potential_id" in row ? words(row.zcrm_potential_id) || null : undefined,
      }));
      return { documents: documents.filter((d) => d.id && d.number), more: (body.page_context as { has_more_page?: boolean } | undefined)?.has_more_page === true };
    },
  };
}
