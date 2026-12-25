import { BIGIN_FIELDS, type BiginRecord } from "../../domain/bigin-record";
import { CrmError, type Crm } from "./index";
import { sendJson, zohoOAuth, type TokenStore, type ZohoOAuthConfig } from "./zoho-oauth";

/** The most records Bigin gives at a time. */
const PER_PAGE = 200;

/**
 * Reads contacts, companies, jobs and visits from the Bigin API v2 (docs/research/bigin-api.md), and only reads: there is
 * one way to Bigin's data here and it is a GET (ADR 0015). Never add one that writes.
 */
export function biginCrm(config: ZohoOAuthConfig, store: TokenStore, opts: { fetch?: typeof fetch; now?: () => number } = {}): Crm {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const now = opts.now ?? (() => Date.now());
  const fail = (message: string, retryable: boolean) => new CrmError(message, retryable);
  const oauth = zohoOAuth(config, store, { fetch: doFetch, now, service: "Bigin", fail });

  async function get(path: string, query: Record<string, string>) {
    for (let attempt = 0; ; attempt++) {
      const t = await oauth.token();
      const res = await sendJson(
        doFetch,
        `${t.apiDomain}/bigin/v2${path}?${new URLSearchParams(query)}`,
        { method: "GET", headers: { authorization: `Zoho-oauthtoken ${t.accessToken}` } },
        fail,
        "Bigin",
      );
      if (res.status === 401 && attempt === 0) {
        await oauth.invalidate();
        continue;
      }
      if (res.status >= 200 && res.status < 300) return res.body;
      const message = typeof res.body.message === "string" ? res.body.message : `HTTP ${res.status}`;
      const code = typeof res.body.code === "string" ? ` (${res.body.code})` : "";
      throw new CrmError(`Bigin: ${message}${code}`, res.status === 429 || res.status >= 500);
    }
  }

  return {
    ready: true,
    /** Bigin keeps these for 60 days, or 120 when they were deleted for good. */
    async deleted(module, page) {
      const body = await get(`/${module}/deleted`, { type: "all", page: String(page), per_page: String(PER_PAGE) });
      return { ids: ((body.data ?? []) as { id: unknown }[]).map((r) => String(r.id)), more: (body.info as { more_records?: boolean } | undefined)?.more_records === true };
    },
    /**
     * Newest change first, so that "changed since" can stop at the first older record. A record that changes while
     * the pages are being read moves to the front: it may be read twice, and the next pass always reads it.
     */
    async page(module, { since, token }) {
      const body = await get(`/${module}`, {
        fields: BIGIN_FIELDS[module].join(","),
        per_page: String(PER_PAGE),
        sort_by: "Modified_Time",
        sort_order: "desc",
        ...(token && { page_token: token }),
      });
      const all = (body.data ?? []) as BiginRecord[]; // no content means no records
      const times = all.map((r) => Date.parse(String(r.Modified_Time)));
      if (times.some((t, i) => Number.isNaN(t) || (i > 0 && t > times[i - 1]!))) {
        throw new CrmError("Bigin: the records didn't come in the order of their last change", false);
      }
      const records = since === null ? all : all.filter((_, i) => times[i]! >= since);
      const info = (body.info ?? {}) as { more_records?: boolean; next_page_token?: string | null; page_token_expiry?: string | null };
      const more = info.more_records === true && records.length === all.length;
      if (more && !info.next_page_token) throw new CrmError("Bigin: there are more records, but no way to the next page", false);
      const expires = Date.parse(info.page_token_expiry ?? "");
      return { records, next: more ? { token: info.next_page_token!, expiresAt: Number.isNaN(expires) ? null : expires } : null };
    },
  };
}
