import { describe, expect, it } from "vitest";
import { CrmError, type CrmContact } from "../../src/worker/adapters";
import { biginCrm } from "../../src/worker/adapters/bigin";
import type { AccessToken, TokenStore } from "../../src/worker/adapters/zoho-oauth";

/**
 * The real Bigin adapter against a scripted `fetch`: checks its requests match
 * docs/research/bigin-api.md. Not a substitute for the manual check against the
 * live account (README, "Connect Bigin").
 */

type Seen = { method: string; url: URL; headers: Record<string, string>; body: any };
type Reply = { status?: number; body?: unknown };

function setup(replies: ((req: Seen) => Reply | undefined)[] = []) {
  const seen: Seen[] = [];
  let token: AccessToken | null = null;
  const store: TokenStore = { get: async () => token, put: async (t) => void (token = t) };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const body = init?.body && headers["content-type"]?.includes("json") ? JSON.parse(String(init.body)) : undefined;
    const req = { method: init?.method ?? "GET", url, headers, body };
    seen.push(req);
    if (url.pathname === "/oauth/v2/token") return Response.json({ access_token: "tok", api_domain: "https://www.zohoapis.com", expires_in: 3600 });
    for (const r of replies) {
      const reply = r(req);
      if (reply) return reply.status === 204 ? new Response(null, { status: 204 }) : Response.json(reply.body, { status: reply.status ?? 200 });
    }
    return Response.json({ data: [{ code: "SUCCESS", status: "success", details: { id: "900" } }] });
  }) as typeof globalThis.fetch;
  const crm = biginCrm({ clientId: "cid", clientSecret: "secret", refreshToken: "refresh", accountsUrl: "https://accounts.zoho.com" }, store, { fetch, now: () => 1_000_000 });
  return { crm, api: () => seen.filter((s) => s.url.pathname.startsWith("/bigin/v2")) };
}

const nandi: CrmContact = { appId: "app-1", kind: "person", name: "Nandi van der Demo", email: "nandi@example.co.za", phones: ["+27821234567"], suburb: "Milkwood" };
const milkwood: CrmContact = { appId: "app-2", kind: "organisation", name: "Milkwood Rentals", email: "accounts@milkwood.example", phones: ["+27215551234"], suburb: null };

describe("creating", () => {
  it("upserts a person into Contacts on App_Contact_ID, without firing Bigin workflows", async () => {
    const { crm, api } = setup();
    expect(await crm.createContact(nandi)).toBe("900");
    const req = api()[0]!;
    expect(`${req.method} ${req.url.origin}${req.url.pathname}`).toBe("POST https://www.zohoapis.com/bigin/v2/Contacts/upsert");
    expect(req.headers.authorization).toBe("Zoho-oauthtoken tok");
    expect(req.body).toEqual({
      data: [{ App_Contact_ID: "app-1", First_Name: "Nandi van der", Last_Name: "Demo", Email: "nandi@example.co.za", Mobile: "+27821234567", Phone: null, Mailing_City: "Milkwood", Mailing_Country: "South Africa" }],
      duplicate_check_fields: ["App_Contact_ID"],
      trigger: [],
    });
  });

  it("upserts an organisation into Accounts (Companies)", async () => {
    const { crm, api } = setup();
    await crm.createContact(milkwood);
    expect(api()[0]!.url.pathname).toBe("/bigin/v2/Accounts/upsert");
    expect(api()[0]!.body.data[0]).toEqual({ App_Contact_ID: "app-2", Account_Name: "Milkwood Rentals", Phone: "+27215551234", Billing_City: null, Billing_Country: "South Africa" });
  });

  it("puts a one-word name in Last_Name, which Bigin requires", async () => {
    const { crm, api } = setup();
    await crm.createContact({ ...nandi, name: "Nandi" });
    expect(api()[0]!.body.data[0]).toMatchObject({ First_Name: null, Last_Name: "Nandi" });
  });

  it("treats a record-level error in a 202 reply as a failure that won't fix itself", async () => {
    const { crm } = setup([() => ({ status: 202, body: { data: [{ code: "MANDATORY_NOT_FOUND", status: "error", message: "required field not found", details: { api_name: "Last_Name" } }] } })]);
    const e = await crm.createContact(nandi).catch((x) => x);
    expect(e).toBeInstanceOf(CrmError);
    expect(e).toMatchObject({ retryable: false, message: "Bigin: required field not found (MANDATORY_NOT_FOUND)" });
  });
});

describe("updating", () => {
  it("updates the record by id", async () => {
    const { crm, api } = setup([() => ({ body: { data: [{ status: "success", details: { id: "55" } }] } })]);
    expect(await crm.updateContact("55", nandi)).toBe("55");
    expect(`${api()[0]!.method} ${api()[0]!.url.pathname}`).toBe("PUT /bigin/v2/Contacts");
    expect(api()[0]!.body).toMatchObject({ data: [{ id: "55", App_Contact_ID: "app-1", Last_Name: "Demo" }], trigger: [] });
  });

  it("creates the record again if it was deleted in Bigin", async () => {
    const { crm, api } = setup([
      (r) => (r.method === "PUT" ? { status: 202, body: { data: [{ code: "INVALID_DATA", status: "error", message: "the id given seems to be invalid", details: { api_name: "id" } }] } } : undefined),
    ]);
    expect(await crm.updateContact("55", nandi)).toBe("900");
    expect(api().map((s) => `${s.method} ${s.url.pathname}`)).toEqual(["PUT /bigin/v2/Contacts", "POST /bigin/v2/Contacts/upsert"]);
  });
});

describe("finding", () => {
  it("searches by phone in both formats, then by email; no content means no match", async () => {
    const { crm, api } = setup([(r) => (r.url.searchParams.get("email") ? { body: { data: [{ id: "77" }] } } : { status: 204 })]);
    expect(await crm.findContact("person", { phones: ["+27821234567"], email: "nandi@example.co.za" })).toBe("77");
    expect(api().map((s) => `${s.url.pathname}?${s.url.searchParams}`)).toEqual([
      "/bigin/v2/Contacts/search?phone=%2B27821234567",
      "/bigin/v2/Contacts/search?phone=0821234567",
      "/bigin/v2/Contacts/search?email=nandi%40example.co.za",
    ]);
  });

  it("searches Companies by phone only", async () => {
    const { crm, api } = setup([() => ({ status: 204 })]);
    expect(await crm.findContact("organisation", { phones: ["+27215551234"], email: "accounts@milkwood.example" })).toBeNull();
    expect(api().map((s) => s.url.pathname)).toEqual(["/bigin/v2/Accounts/search", "/bigin/v2/Accounts/search"]);
  });
});

describe("errors", () => {
  it("treats rate limits and outages as retryable", async () => {
    const { crm } = setup([() => ({ status: 429, body: { code: "TOO_MANY_REQUESTS", message: "too many requests", status: "error" } })]);
    expect(await crm.createContact(nandi).catch((x) => x)).toMatchObject({ retryable: true, message: "Bigin: too many requests (TOO_MANY_REQUESTS)" });
  });

  it("treats a permission problem as not retryable", async () => {
    const { crm } = setup([() => ({ status: 403, body: { code: "NO_PERMISSION", message: "permission denied", status: "error" } })]);
    expect(await crm.createContact(nandi).catch((x) => x)).toMatchObject({ retryable: false });
  });
});
