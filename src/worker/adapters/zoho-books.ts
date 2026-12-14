import { nationalForm } from "../../domain/phone";
import { LedgerError, type Ledger, type LedgerContact, type LedgerContactRef, type LedgerItem } from "./index";

/**
 * The real Ledger adapter: Zoho Books API v3 with a Self Client refresh token
 * (docs/research/zoho-books-api.md §2). Secrets come from Worker secrets only.
 */
export interface ZohoBooksConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  organizationId: string;
  /** e.g. https://accounts.zoho.com (US) or https://accounts.zoho.eu (EU). */
  accountsUrl: string;
}

export interface AccessToken {
  accessToken: string;
  /** e.g. https://www.zohoapis.com, as returned with the token. */
  apiDomain: string;
  expiresAt: number;
}

/** Shared cache for the access token, so isolates don't each refresh (Zoho allows 10 refreshes per 10 minutes). */
export interface TokenStore {
  get(): Promise<AccessToken | null>;
  put(token: AccessToken | null): Promise<void>;
}

/** Keeps the access token in D1 (table ledger_token). The refresh token never goes in D1. */
export function d1TokenStore(db: D1Database): TokenStore {
  return {
    async get() {
      const r = await db
        .prepare("SELECT access_token, api_domain, expires_at FROM ledger_token WHERE id = 1")
        .first<{ access_token: string; api_domain: string; expires_at: number }>();
      return r ? { accessToken: r.access_token, apiDomain: r.api_domain, expiresAt: r.expires_at } : null;
    },
    async put(t) {
      if (!t) {
        await db.prepare("DELETE FROM ledger_token WHERE id = 1").run();
        return;
      }
      await db
        .prepare(
          `INSERT INTO ledger_token (id, access_token, api_domain, expires_at) VALUES (1, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET access_token = excluded.access_token, api_domain = excluded.api_domain, expires_at = excluded.expires_at`,
        )
        .bind(t.accessToken, t.apiDomain, t.expiresAt)
        .run();
    },
  };
}

const REFRESH_EARLY_MS = 5 * 60_000;
const TIMEOUT_MS = 15_000;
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

export function zohoBooksLedger(config: ZohoBooksConfig, store: TokenStore, opts: { fetch?: typeof fetch; now?: () => number } = {}): Ledger {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? (() => Date.now());

  async function send(url: string, init: RequestInit): Promise<{ status: number; body: ZohoBody }> {
    let res: Response;
    try {
      res = await doFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      throw new LedgerError(`Couldn't reach Zoho Books: ${e instanceof Error ? e.message : String(e)}`, true);
    }
    const body = (await res.json().catch(() => ({}))) as ZohoBody;
    return { status: res.status, body };
  }

  async function refresh(): Promise<AccessToken> {
    const form = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: "refresh_token",
    });
    const { status, body } = await send(`${config.accountsUrl}/oauth/v2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: form.toString(),
    });
    const accessToken = body.access_token;
    if (status !== 200 || typeof accessToken !== "string") {
      const reason = typeof body.error === "string" ? body.error : `HTTP ${status}`;
      throw new LedgerError(`Zoho Books sign-in failed (${reason}). Check the Zoho secrets on the Worker.`, status === 429 || status >= 500);
    }
    const token = {
      accessToken,
      apiDomain: typeof body.api_domain === "string" ? body.api_domain : "https://www.zohoapis.com",
      expiresAt: now() + (typeof body.expires_in === "number" ? body.expires_in : 3600) * 1000,
    };
    await store.put(token);
    return token;
  }

  async function token(): Promise<AccessToken> {
    const cached = await store.get();
    if (cached && cached.expiresAt - REFRESH_EARLY_MS > now()) return cached;
    return refresh();
  }

  async function call(method: string, path: string, opts: { query?: Record<string, string>; json?: unknown } = {}): Promise<ZohoBody> {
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
        await store.put(null); // token revoked or expired early: refresh once and retry
        continue;
      }
      if (status >= 200 && status < 300 && (body.code === undefined || body.code === 0)) return body;
      const message = typeof body.message === "string" ? body.message : `HTTP ${status}`;
      throw new LedgerError(`Zoho Books: ${message}${typeof body.code === "number" ? ` (code ${body.code})` : ""}`, status === 429 || status >= 500);
    }
  }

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
