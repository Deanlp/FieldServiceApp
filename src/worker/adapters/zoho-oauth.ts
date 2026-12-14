import type { OutsideSystemError } from "./index";

/**
 * Zoho OAuth for a server with no user present: a Self Client refresh token
 * (a Worker secret) swapped for one-hour access tokens, cached in one place so
 * Worker isolates don't each refresh. Zoho limits refreshes (Books: 10 per 10
 * minutes; Bigin: 5 per minute, with a 10-minute lock-out). Shared by the
 * Zoho Books and Bigin adapters, each with its own refresh token and cache row.
 */
export interface ZohoOAuthConfig {
  clientId: string;
  clientSecret: string;
  refreshToken: string;
  /** e.g. https://accounts.zoho.com (US) or https://accounts.zoho.eu (EU). */
  accountsUrl: string;
}

export interface AccessToken {
  accessToken: string;
  /** e.g. https://www.zohoapis.com, as returned with the token. */
  apiDomain: string;
  expiresAt: number;
}

/** Shared cache for one service's access token. */
export interface TokenStore {
  get(): Promise<AccessToken | null>;
  put(token: AccessToken | null): Promise<void>;
}

/** Keeps a service's access token in D1 (table oauth_token). Refresh tokens never go in D1. */
export function d1TokenStore(db: D1Database, service: "zoho_books" | "bigin"): TokenStore {
  return {
    async get() {
      const r = await db
        .prepare("SELECT access_token, api_domain, expires_at FROM oauth_token WHERE service = ?")
        .bind(service)
        .first<{ access_token: string; api_domain: string; expires_at: number }>();
      return r ? { accessToken: r.access_token, apiDomain: r.api_domain, expiresAt: r.expires_at } : null;
    },
    async put(t) {
      if (!t) {
        await db.prepare("DELETE FROM oauth_token WHERE service = ?").bind(service).run();
        return;
      }
      await db
        .prepare(
          `INSERT INTO oauth_token (service, access_token, api_domain, expires_at) VALUES (?, ?, ?, ?)
           ON CONFLICT (service) DO UPDATE SET access_token = excluded.access_token, api_domain = excluded.api_domain, expires_at = excluded.expires_at`,
        )
        .bind(service, t.accessToken, t.apiDomain, t.expiresAt)
        .run();
    },
  };
}

const REFRESH_EARLY_MS = 5 * 60_000;
export const TIMEOUT_MS = 15_000;

export type Fetch = typeof fetch;

/** Sends a request with a timeout; a network failure becomes a retryable error. */
export async function sendJson(
  doFetch: Fetch,
  url: string,
  init: RequestInit,
  fail: (message: string, retryable: boolean) => OutsideSystemError,
  service: string,
): Promise<{ status: number; body: Record<string, unknown> }> {
  let res: Response;
  try {
    res = await doFetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (e) {
    throw fail(`Couldn't reach ${service}: ${e instanceof Error ? e.message : String(e)}`, true);
  }
  const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  return { status: res.status, body };
}

/** Returns a cached access token, refreshing it about 5 minutes before it expires. */
export function zohoOAuth(
  config: ZohoOAuthConfig,
  store: TokenStore,
  opts: { fetch: Fetch; now: () => number; service: string; fail: (message: string, retryable: boolean) => OutsideSystemError },
) {
  async function refresh(): Promise<AccessToken> {
    const form = new URLSearchParams({
      client_id: config.clientId,
      client_secret: config.clientSecret,
      refresh_token: config.refreshToken,
      grant_type: "refresh_token",
    });
    const { status, body } = await sendJson(
      opts.fetch,
      `${config.accountsUrl}/oauth/v2/token`,
      { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" }, body: form.toString() },
      opts.fail,
      opts.service,
    );
    const accessToken = body.access_token;
    if (status !== 200 || typeof accessToken !== "string") {
      const reason = typeof body.error === "string" ? body.error : `HTTP ${status}`;
      // access_denied after too many refreshes is a temporary lock-out, so worth retrying later.
      const retryable = status === 429 || status >= 500 || reason === "access_denied";
      throw opts.fail(`${opts.service} sign-in failed (${reason}). Check the Zoho secrets on the Worker.`, retryable);
    }
    const token = {
      accessToken,
      apiDomain: typeof body.api_domain === "string" ? body.api_domain : "https://www.zohoapis.com",
      expiresAt: opts.now() + (typeof body.expires_in === "number" ? body.expires_in : 3600) * 1000,
    };
    await store.put(token);
    return token;
  }

  return {
    async token(): Promise<AccessToken> {
      const cached = await store.get();
      if (cached && cached.expiresAt - REFRESH_EARLY_MS > opts.now()) return cached;
      return refresh();
    },
    /** Forget the cached token (Zoho said it is no longer valid). */
    async invalidate() {
      await store.put(null);
    },
  };
}
