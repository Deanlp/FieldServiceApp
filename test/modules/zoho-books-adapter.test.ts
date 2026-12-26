import { describe, expect, it } from "vitest";
import { LedgerError, type LedgerContact } from "../../src/worker/adapters";
import { zohoBooksLedger, zohoBooksReader, type AccessToken, type TokenStore } from "../../src/worker/adapters/zoho-books";

/**
 * The real Zoho Books adapter against a scripted `fetch`: checks the requests it
 * makes match docs/research/zoho-books-api.md. Not a substitute for the manual
 * check against the live organisation (README, "Connect Zoho Books").
 */

type Seen = { method: string; url: URL; headers: Record<string, string>; body: unknown };
type Reply = { status?: number; body: unknown };

function setup(replies: ((req: Seen) => Reply | undefined)[] = []) {
  const seen: Seen[] = [];
  let token: AccessToken | null = null;
  let now = 1_000_000;
  const store: TokenStore = { get: async () => token, put: async (t) => void (token = t) };
  const fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const headers = Object.fromEntries(new Headers(init?.headers).entries());
    const raw = init?.body ? String(init.body) : undefined;
    const body = raw === undefined ? undefined : headers["content-type"]?.includes("json") ? JSON.parse(raw) : Object.fromEntries(new URLSearchParams(raw));
    const req = { method: init?.method ?? "GET", url, headers, body };
    seen.push(req);
    if (url.pathname === "/oauth/v2/token") {
      return Response.json({ access_token: `tok${seen.filter((s) => s.url.pathname === "/oauth/v2/token").length}`, api_domain: "https://www.zohoapis.com", expires_in: 3600 });
    }
    for (const r of replies) {
      const reply = r(req);
      if (reply) return Response.json(reply.body, { status: reply.status ?? 200 });
    }
    return Response.json({ code: 0, message: "success" });
  }) as typeof globalThis.fetch;
  const config = { clientId: "cid", clientSecret: "secret", refreshToken: "refresh", organizationId: "org1", accountsUrl: "https://accounts.zoho.com" };
  const ledger = zohoBooksLedger(config, store, { fetch, now: () => now });
  const reader = zohoBooksReader(config, store, { fetch, now: () => now });
  const api = () => seen.filter((s) => s.url.pathname.startsWith("/books/v3"));
  return { ledger, reader, seen, api, advance: (ms: number) => void (now += ms) };
}

const nandi: LedgerContact = {
  appId: "app-1",
  kind: "person",
  name: "Nandi van der Demo",
  email: "nandi@example.co.za",
  phones: ["+27821234567", "+27215550000"],
  address: { line: "14 Kettle Lane", suburb: "Milkwood" },
};

describe("signing in to Zoho", () => {
  it("refreshes the access token once, then reuses it until 5 minutes before expiry", async () => {
    const { ledger, seen, advance } = setup();
    await ledger.listItems();
    await ledger.listItems();
    const refreshes = () => seen.filter((s) => s.url.pathname === "/oauth/v2/token");
    expect(refreshes()).toHaveLength(1);
    expect(refreshes()[0]!.body).toEqual({ client_id: "cid", client_secret: "secret", refresh_token: "refresh", grant_type: "refresh_token" });

    advance(56 * 60_000);
    await ledger.listItems();
    expect(refreshes()).toHaveLength(2);
  });

  it("sends the token in the header and the organisation on every call", async () => {
    const { ledger, api } = setup();
    await ledger.listItems();
    expect(api()[0]!.headers.authorization).toBe("Zoho-oauthtoken tok1");
    expect(api()[0]!.url.origin).toBe("https://www.zohoapis.com");
    expect(api()[0]!.url.searchParams.get("organization_id")).toBe("org1");
  });

  it("refreshes and retries once when Zoho says the token is no longer valid", async () => {
    let rejected = false;
    const { ledger, api } = setup([
      () => (rejected ? undefined : ((rejected = true), { status: 401, body: { code: 57, message: "You are not authorized" } })),
    ]);
    await ledger.listItems();
    expect(api().map((s) => s.headers.authorization)).toEqual(["Zoho-oauthtoken tok1", "Zoho-oauthtoken tok2"]);
  });
});

describe("contacts", () => {
  it("creates a person as an individual customer with a primary contact person", async () => {
    const { ledger, api } = setup([
      (r) => (r.method === "POST" ? { status: 201, body: { code: 0, contact: { contact_id: "z1", contact_persons: [{ contact_person_id: "p1", is_primary_contact: true }] } } } : undefined),
    ]);
    expect(await ledger.createContact(nandi)).toEqual({ contactId: "z1", personId: "p1" });
    expect(api()[0]!.url.pathname).toBe("/books/v3/contacts");
    expect(api()[0]!.body).toEqual({
      contact_name: "Nandi van der Demo",
      contact_type: "customer",
      customer_sub_type: "individual",
      billing_address: { address: "14 Kettle Lane", street2: "Milkwood", country: "South Africa" },
      contact_persons: [{ first_name: "Nandi van der", last_name: "Demo", email: "nandi@example.co.za", phone: "+27821234567", mobile: "+27215550000", is_primary_contact: true }],
    });
  });

  it("creates an organisation as a business, with its company name", async () => {
    const { ledger, api } = setup([() => ({ body: { code: 0, contact: { contact_id: "z2", contact_persons: [] } } })]);
    await ledger.createContact({ ...nandi, kind: "organisation", name: "Milkwood Rentals" });
    expect(api()[0]!.body).toMatchObject({ contact_name: "Milkwood Rentals", customer_sub_type: "business", company_name: "Milkwood Rentals" });
  });

  it("updates the contact without sending its contact persons, then updates the primary person on its own", async () => {
    const { ledger, api } = setup();
    expect(await ledger.updateContact({ contactId: "z1", personId: "p1" }, nandi)).toEqual({ contactId: "z1", personId: "p1" });
    expect(api().map((s) => `${s.method} ${s.url.pathname}`)).toEqual(["PUT /books/v3/contacts/z1", "PUT /books/v3/contacts/contactpersons/p1"]);
    expect(api()[0]!.body).not.toHaveProperty("contact_persons"); // a partial list would delete Zoho's other people
    expect(api()[1]!.body).toMatchObject({ contact_id: "z1", email: "nandi@example.co.za", phone: "+27821234567" });
  });

  it("looks up the primary person when linking an existing Zoho contact", async () => {
    const { ledger, api } = setup([
      (r) => (r.method === "GET" ? { body: { code: 0, contact: { contact_persons: [{ contact_person_id: "other" }, { contact_person_id: "main", is_primary_contact: true }] } } } : undefined),
    ]);
    expect(await ledger.updateContact({ contactId: "z9", personId: null }, nandi)).toEqual({ contactId: "z9", personId: "main" });
    expect(api().map((s) => `${s.method} ${s.url.pathname}`)).toEqual(["PUT /books/v3/contacts/z9", "GET /books/v3/contacts/z9", "PUT /books/v3/contacts/contactpersons/main"]);
  });

  it("searches by each phone number in both formats, then by email", async () => {
    const { ledger, api } = setup([(r) => (r.url.searchParams.get("email") ? { body: { code: 0, contacts: [{ contact_id: "z7" }] } } : { body: { code: 0, contacts: [] } })]);
    expect(await ledger.findContact({ phones: ["+27821234567"], email: "nandi@example.co.za" })).toBe("z7");
    expect(api().map((s) => s.url.searchParams.get("phone") ?? s.url.searchParams.get("email"))).toEqual(["+27821234567", "0821234567", "nandi@example.co.za"]);
  });
});

describe("the item list", () => {
  it("pages through every active item", async () => {
    const { ledger, api } = setup([
      (r) => {
        const page = Number(r.url.searchParams.get("page"));
        return {
          body: {
            code: 0,
            items: [{ item_id: `i${page}`, sku: page === 1 ? "818650277" : "", name: ` Part ${page} `, rate: 99.5, unit: "pcs" }],
            page_context: { has_more_page: page < 2 },
          },
        };
      },
    ]);
    expect(await ledger.listItems()).toEqual([
      { itemId: "i1", sku: "818650277", name: "Part 1", description: null, rate: 99.5, unit: "pcs" },
      { itemId: "i2", sku: null, name: "Part 2", description: null, rate: 99.5, unit: "pcs" },
    ]);
    expect(api()[0]!.url.searchParams.get("filter_by")).toBe("Status.Active");
    expect(api()[0]!.url.searchParams.get("per_page")).toBe("200");
  });
});

describe("errors", () => {
  it("treats rate limits and outages as retryable", async () => {
    const { ledger } = setup([() => ({ status: 429, body: { code: 44, message: "Too many requests" } })]);
    const e = await ledger.listItems().catch((x) => x);
    expect(e).toBeInstanceOf(LedgerError);
    expect(e).toMatchObject({ retryable: true, message: "Zoho Books: Too many requests (code 44)" });
  });

  it("treats a rejected request as not retryable, with Zoho's message", async () => {
    const { ledger } = setup([() => ({ status: 400, body: { code: 3062, message: "The contact name already exists." } })]);
    const e = await ledger.createContact(nandi).catch((x) => x);
    expect(e).toMatchObject({ retryable: false, message: "Zoho Books: The contact name already exists. (code 3062)" });
  });
});

describe("reading quotes, invoices and purchase orders", () => {
  /** What Zoho sends along that the app has no business with. */
  const more = { customer_name: "Nandi van der Demo", vendor_name: "Demo Parts", total: 1234.5, balance: 1234.5, currency_code: "ZAR" };

  it("keeps the numbers and what points to a job, and nothing about money or people", async () => {
    const { reader, api } = setup([
      ({ url }) =>
        url.pathname === "/books/v3/estimates"
          ? { body: { code: 0, estimates: [{ estimate_id: "71", estimate_number: "EST-000001", date: "2026-10-20", status: "accepted", reference_number: " AR501 ", zcrm_potential_id: "b1", custom_fields: [{ label: "Note", value: "AR777" }], ...more }], page_context: { page: 2, has_more_page: true } } }
          : undefined,
    ]);
    expect(await reader.page("Quote", 2)).toEqual({
      documents: [{ id: "71", kind: "Quote", number: "EST-000001", date: "2026-10-20", status: "accepted", reference: "AR501", extra: [], biginJobId: "b1" }],
      more: true,
    });
    expect(api()).toHaveLength(1);
    expect(api()[0]).toMatchObject({ method: "GET", body: undefined });
    expect(Object.fromEntries(api()[0]!.url.searchParams)).toEqual({ organization_id: "org1", page: "2", per_page: "200", sort_column: "created_time", filter_by: "Status.All" });
  });

  it("tells a document without a link to Bigin from a list that doesn't say", async () => {
    const { reader } = setup([({ url }) => (url.pathname === "/books/v3/invoices" ? { body: { code: 0, invoices: [{ invoice_id: "1", invoice_number: "INV-1", zcrm_potential_id: "" }, { invoice_id: "2", invoice_number: "INV-2", date: "" }] } } : undefined)]);
    const { documents, more } = await reader.page("Invoice", 1);
    expect(documents.map((d) => [d.number, d.date, d.biginJobId])).toEqual([["INV-1", null, null], ["INV-2", null, undefined]]);
    expect(more).toBe(false);
  });

  it("reads the extra fields of a purchase order, however Zoho sends them", async () => {
    const { reader } = setup([
      ({ url }) =>
        url.pathname === "/books/v3/purchaseorders"
          ? { body: { code: 0, purchaseorders: [{ purchaseorder_id: "9", purchaseorder_number: "PO-1", reference_number: "Q-1", cf_job: "AR501", cf_job_unformatted: "AR501", custom_fields: [{ value: "AR502" }, { value: null }], ...more }] } }
          : undefined,
    ]);
    expect((await reader.page("Purchase order", 1)).documents).toMatchObject([{ reference: "Q-1", extra: ["AR502", "AR501"], biginJobId: undefined }]);
  });

  it("says what Zoho says when it refuses", async () => {
    const { reader } = setup([({ url }) => (url.pathname.startsWith("/books/v3") ? { status: 401, body: { code: 57, message: "You are not authorized to perform this operation" } } : undefined)]);
    await expect(reader.page("Quote", 1)).rejects.toThrow("You are not authorized to perform this operation");
  });
});
