import { nationalForm } from "../../domain/phone";
import { CrmError, type Crm, type CrmContact } from "./index";
import { sendJson, zohoOAuth, type TokenStore, type ZohoOAuthConfig } from "./zoho-oauth";

/**
 * The real CRM adapter: Bigin API v2 (docs/research/bigin-api.md).
 * A person goes to the Contacts module, an organisation to Accounts (Companies in Bigin's screens).
 * Requires a custom field `App_Contact_ID`, set to "Do not allow duplicate values", on both modules.
 */
export const APP_ID_FIELD = "App_Contact_ID";

const moduleFor = (kind: CrmContact["kind"]) => (kind === "person" ? "Contacts" : "Accounts");

function splitName(name: string) {
  const parts = name.trim().split(/\s+/);
  if (parts.length === 1) return { First_Name: null, Last_Name: parts[0]! };
  return { First_Name: parts.slice(0, -1).join(" "), Last_Name: parts[parts.length - 1]! };
}

/** Only what marketing needs: name, phone, email, suburb (POPIA minimality). Empty values clear Bigin's: the app is master. */
function record(c: CrmContact): Record<string, unknown> {
  if (c.kind === "person") {
    return {
      [APP_ID_FIELD]: c.appId,
      ...splitName(c.name),
      Email: c.email,
      Mobile: c.phones[0] ?? null,
      Phone: c.phones[1] ?? null,
      Mailing_City: c.suburb,
      Mailing_Country: "South Africa",
    };
  }
  return {
    [APP_ID_FIELD]: c.appId,
    Account_Name: c.name,
    Phone: c.phones[0] ?? null,
    Billing_City: c.suburb,
    Billing_Country: "South Africa",
  };
}

type Outcome = { code?: string; status?: string; message?: string; details?: { id?: string; api_name?: string } };

export function biginCrm(config: ZohoOAuthConfig, store: TokenStore, opts: { fetch?: typeof fetch; now?: () => number } = {}): Crm {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? (() => Date.now());
  const fail = (message: string, retryable: boolean) => new CrmError(message, retryable);
  const oauth = zohoOAuth(config, store, { fetch: doFetch, now, service: "Bigin", fail });

  async function call(method: string, path: string, opts: { query?: Record<string, string>; json?: unknown } = {}) {
    for (let attempt = 0; ; attempt++) {
      const t = await oauth.token();
      const qs = opts.query ? `?${new URLSearchParams(opts.query)}` : "";
      const res = await sendJson(
        doFetch,
        `${t.apiDomain}/bigin/v2${path}${qs}`,
        {
          method,
          headers: { authorization: `Zoho-oauthtoken ${t.accessToken}`, ...(opts.json === undefined ? {} : { "content-type": "application/json" }) },
          body: opts.json === undefined ? undefined : JSON.stringify(opts.json),
        },
        fail,
        "Bigin",
      );
      if (res.status === 401 && attempt === 0) {
        await oauth.invalidate();
        continue;
      }
      if (res.status >= 200 && res.status < 300) return res;
      const message = typeof res.body.message === "string" ? res.body.message : `HTTP ${res.status}`;
      const code = typeof res.body.code === "string" ? ` (${res.body.code})` : "";
      throw new CrmError(`Bigin: ${message}${code}`, res.status === 429 || res.status >= 500);
    }
  }

  /** Bigin reports each record's result separately, often with HTTP 202: check it, not just the status. */
  function outcome(body: Record<string, unknown>): Outcome {
    const first = (body.data as Outcome[] | undefined)?.[0];
    if (!first) throw new CrmError("Bigin: the reply had no result for the record", true);
    return first;
  }
  const recordError = (o: Outcome) => new CrmError(`Bigin: ${o.message ?? "the record was not saved"}${o.code ? ` (${o.code})` : ""}`, false);

  async function create(c: CrmContact): Promise<string> {
    // Upsert on our own id, so a retry after a lost reply updates instead of duplicating.
    const { body } = await call("POST", `/${moduleFor(c.kind)}/upsert`, {
      json: { data: [record(c)], duplicate_check_fields: [APP_ID_FIELD], trigger: [] },
    });
    const o = outcome(body);
    if (o.status !== "success" || !o.details?.id) throw recordError(o);
    return o.details.id;
  }

  return {
    async findContact(kind, { phones, email }) {
      const tries: Record<string, string>[] = [];
      for (const p of phones) tries.push({ phone: p }, { phone: nationalForm(p) });
      if (email && kind === "person") tries.push({ email });
      for (const query of tries) {
        const { status, body } = await call("GET", `/${moduleFor(kind)}/search`, { query });
        if (status === 204) continue; // no match
        const id = (body.data as { id?: string }[] | undefined)?.[0]?.id;
        if (id) return id;
      }
      return null;
    },

    createContact: create,

    async updateContact(recordId, c) {
      const { body } = await call("PUT", `/${moduleFor(c.kind)}`, { json: { data: [{ id: recordId, ...record(c) }], trigger: [] } });
      const o = outcome(body);
      if (o.status === "success") return o.details?.id ?? recordId;
      // Deleted in Bigin since we linked it: create it again rather than fail for ever.
      if (o.code === "INVALID_DATA" && o.details?.api_name === "id") return create(c);
      throw recordError(o);
    },
  };
}
