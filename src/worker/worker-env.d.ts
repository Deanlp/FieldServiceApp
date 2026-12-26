declare namespace Cloudflare {
  interface Env {
    DB: D1Database;
    PHOTOS: R2Bucket;
    ASSETS: Fetcher;
    /** Cloudflare Workers AI, which reads a pasted message for a new Job (ADR 0023), and the model that does it. */
    AI?: Ai;
    JOB_READER_MODEL?: string;
    /** Secret used once to create the owner account (POST /api/setup). */
    SETUP_TOKEN?: string;
    /** Resend API key (secret) and the From address, e.g. "Happy Appliances <noreply@send.example.co.za>". */
    RESEND_API_KEY?: string;
    MAIL_FROM?: string;
    /** Local development: print emails (including sign-in codes) to the console instead of sending. */
    DEV_MAIL_TO_CONSOLE?: string;
    /** Zoho Books Self Client (secrets) and organisation. Unset: Zoho Books is "not connected yet". */
    ZOHO_CLIENT_ID?: string;
    ZOHO_CLIENT_SECRET?: string;
    ZOHO_REFRESH_TOKEN?: string;
    ZOHO_ORGANIZATION_ID?: string;
    /** Zoho accounts server for the organisation's data centre; defaults to https://accounts.zoho.com. */
    ZOHO_ACCOUNTS_URL?: string;
    /** Bigin refresh token (secret), with a scope that can only read. Client id and secret default to the Zoho Books ones (same Self Client). */
    BIGIN_REFRESH_TOKEN?: string;
    BIGIN_CLIENT_ID?: string;
    BIGIN_CLIENT_SECRET?: string;
    /** Geoapify server-side API key (secret), for travel km. Unset: travel km is "not connected yet". */
    GEOAPIFY_API_KEY?: string;
  }
  interface GlobalProps {
    mainModule: typeof import("./index");
  }
}
