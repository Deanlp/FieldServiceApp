import { describe, expect, it } from "vitest";
import { CrmError } from "../../src/worker/adapters";
import { biginCrm } from "../../src/worker/adapters/bigin";
import type { AccessToken, TokenStore } from "../../src/worker/adapters/zoho-oauth";

/** The real Bigin adapter against a scripted `fetch`. Not a substitute for a check against the live account (README, "Connect Bigin"). */

type Reply = { status?: number; body?: unknown };
function setup(...replies: Reply[]) {
  const seen: { method: string; url: URL; auth: string | null }[] = [];
  let token: AccessToken | null = null;
  const store: TokenStore = { get: async () => token, put: async (t) => void (token = t) };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    seen.push({ method: init?.method ?? "GET", url, auth: new Headers(init?.headers).get("authorization") });
    if (url.pathname === "/oauth/v2/token") return Response.json({ access_token: `tok${seen.length}`, api_domain: "https://www.zohoapis.com", expires_in: 3600 });
    const { status = 200, body } = replies.shift() ?? { status: 204 };
    return status === 204 ? new Response(null, { status }) : Response.json(body, { status });
  }) as typeof globalThis.fetch;
  const crm = biginCrm({ clientId: "cid", clientSecret: "secret", refreshToken: "refresh", accountsUrl: "https://accounts.zoho.com" }, store, { fetch, now: () => 1_000_000 });
  return { crm, seen, api: () => seen.filter((s) => s.url.pathname.startsWith("/bigin/")) };
}
const at = (id: string, time: string) => ({ id, Last_Name: "Example", Modified_Time: time });
const ALL = { since: null, token: null };

describe("reading from Bigin", () => {
  it("asks for the named fields, newest change first, and gives the way to the next page", async () => {
    const { crm, api } = setup({ body: { data: [at("1", "2026-11-02T10:00:00+02:00")], info: { more_records: true, next_page_token: "next", page_token_expiry: "2026-11-03T10:00:00+02:00" } } });
    const page = await crm.page("Contacts", { since: null, token: "this" });
    expect(page).toEqual({ records: [at("1", "2026-11-02T10:00:00+02:00")], next: { token: "next", expiresAt: Date.parse("2026-11-03T08:00:00Z") } });
    const { method, url, auth } = api()[0]!;
    expect([method, url.origin + url.pathname, auth]).toEqual(["GET", "https://www.zohoapis.com/bigin/v2/Contacts", "Zoho-oauthtoken tok1"]);
    expect(Object.fromEntries(url.searchParams)).toEqual({
      fields: "First_Name,Last_Name,Account_Name,Mobile,Phone,Home_Phone,Email,Mailing_Street,Mailing_City,Mailing_State,Mailing_Zip,Mailing_Country,Description,Modified_Time",
      per_page: "200", sort_by: "Modified_Time", sort_order: "desc", page_token: "this",
    });
  });

  it("stops at the first record that hasn't changed since", async () => {
    const { crm } = setup({ body: { data: [at("1", "2026-11-02T10:00:00+02:00"), at("2", "2026-11-02T09:00:00+02:00"), at("3", "2026-11-01T09:00:00+02:00")], info: { more_records: true, next_page_token: "next" } } });
    const page = await crm.page("Contacts", { since: Date.parse("2026-11-02T07:00:00Z"), token: null });
    expect([page.records.map((r) => r.id), page.next]).toEqual([["1", "2"], null]);
  });

  it("asks which records were deleted, a page at a time", async () => {
    const { crm, api } = setup({ body: { data: [{ id: 7, type: "recycle" }, { id: "8" }], info: { more_records: true } } }, { status: 204 });
    expect(await crm.deleted("Events", 2)).toEqual({ ids: ["7", "8"], more: true });
    expect(await crm.deleted("Pipelines", 1)).toEqual({ ids: [], more: false });
    expect(api().map((s) => `${s.url.pathname}${s.url.search}`)).toEqual(["/bigin/v2/Events/deleted?type=all&page=2&per_page=200", "/bigin/v2/Pipelines/deleted?type=all&page=1&per_page=200"]);
  });

  it("takes no content as no records", async () => {
    expect(await setup({ status: 204 }).crm.page("Accounts", ALL)).toEqual({ records: [], next: null });
  });

  it("refuses an answer in another order, because it could miss changes", async () => {
    const { crm } = setup({ body: { data: [at("1", "2026-11-01T10:00:00+02:00"), at("2", "2026-11-02T10:00:00+02:00")] } });
    await expect(crm.page("Contacts", ALL)).rejects.toThrow(/order/);
  });

  it("gets a new access token once when Bigin says that the old one has ended", async () => {
    const { crm, api } = setup({ status: 401, body: { code: "INVALID_TOKEN" } }, { status: 204 });
    await crm.page("Contacts", ALL);
    expect(api().map((s) => s.auth)).toEqual(["Zoho-oauthtoken tok1", "Zoho-oauthtoken tok3"]);
  });

  it.each([[429, true], [500, true], [403, false], [400, false]])("knows whether trying again after HTTP %s can help", async (status, retryable) => {
    const { crm } = setup({ status, body: { code: "SOME_CODE", message: "some reason" } });
    const e = await crm.page("Contacts", ALL).catch((x) => x);
    expect(e).toBeInstanceOf(CrmError);
    expect(e).toMatchObject({ retryable, message: "Bigin: some reason (SOME_CODE)" });
  });
});

it("nothing here can write to Bigin: it can only read, and every request to Bigin's data is a GET", async () => {
  const { crm, seen } = setup({ status: 401, body: {} }, { status: 204 }, { status: 204 }, { status: 204 });
  expect(Object.keys(crm).sort()).toEqual(["deleted", "page", "ready"]);
  await crm.page("Contacts", ALL);
  await crm.page("Accounts", { since: 5, token: "t" });
  await crm.deleted("Events", 1);
  for (const { method, url } of seen) expect(`${method} ${url.host}`).toMatch(/^(GET www\.zohoapis\.com|POST accounts\.zoho\.com)$/);
});
