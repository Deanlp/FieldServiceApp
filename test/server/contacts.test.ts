import { env } from "cloudflare:workers";
import { describe, expect, it } from "vitest";
import { harness } from "../support/auth";

async function office() {
  const h = harness();
  const cookie = await h.setupOwner();
  const create = (body: unknown) => h.call("POST", "/api/contacts", body, cookie);
  const search = async (q: string) => (await h.call("GET", `/api/contacts?q=${encodeURIComponent(q)}`, undefined, cookie)).body;
  return { h, cookie, create, search };
}

const person = {
  kind: "person",
  name: "Nandi Example",
  phones: ["082 123 4567"],
  email: "Nandi@Example.co.za",
  addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }],
};

describe("creating a contact", () => {
  it("saves a person with a normalised SA phone number and lower-case email", async () => {
    const { create } = await office();

    const res = await create(person);

    expect(res.status).toBe(201);
    expect(res.body.contact).toMatchObject({
      kind: "person",
      name: "Nandi Example",
      phones: ["+27821234567"],
      email: "nandi@example.co.za",
      addresses: [{ line: "14 Kettle Lane", suburb: "Milkwood" }],
    });
    expect(res.body.warnings).toEqual([]);
  });

  it("saves an organisation", async () => {
    const { create } = await office();

    const res = await create({ kind: "organisation", name: "Hirsch's", phones: ["021 555 0101"] });

    expect(res.body.contact).toMatchObject({ kind: "organisation", phones: ["+27215550101"], email: null });
  });

  it.each(["123", "082 123 456", "44 20 7946 0958", "+44 20", "abc"])("rejects %s as a phone number", async (phone) => {
    const { create } = await office();

    const res = await create({ ...person, phones: [phone] });

    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: "invalid_phone", value: phone });
  });

  it("requires a name, but no phone number", async () => {
    const { create } = await office();
    expect((await create({ ...person, name: " " })).body).toEqual({ error: "kind_and_name_required" });
    const res = await create({ ...person, phones: [] });
    expect([res.status, res.body.contact.phones]).toEqual([201, []]);
  });

  it("takes a number from another country with its code, finds it, and knows it again however it is typed", async () => {
    const { create, search } = await office();
    const { contact } = (await create({ ...person, phones: ["+44 (0)20 7946 0958"] })).body;
    expect(contact.phones).toEqual(["+442079460958"]);
    for (const q of ["7946 0958", "+44 20 7946", "0044 20 7946"]) expect([q, (await search(q)).map((c: any) => c.id)]).toEqual([q, [contact.id]]);
    const { warnings } = (await create({ kind: "person", name: "Other", phones: ["0044 20 7946 0958"] })).body;
    expect(warnings).toEqual([expect.objectContaining({ field: "phone", value: "+442079460958", contactId: contact.id })]);
  });

  it("keeps a number that isn't valid as it was typed, once somebody says so, and finds it", async () => {
    const { h, cookie, create, search } = await office();
    const phones = ["20 7946 0958", "082 123 4567"];
    const { contact } = (await create({ ...person, phones, keepNumbers: true })).body;
    expect(contact.phones).toEqual(["20 7946 0958", "+27821234567"]);
    expect((await search("7946 0958")).map((c: any) => c.id)).toEqual([contact.id]);
    // It is asked again at the next change, and never counts as somebody else's number.
    expect((await h.call("PATCH", `/api/contacts/${contact.id}`, { ...person, phones }, cookie)).body).toEqual({ error: "invalid_phone", value: "20 7946 0958" });
    expect((await create({ kind: "person", name: "Other", phones: [phones[0]], keepNumbers: true })).body.warnings).toEqual([]);
    expect((await create({ ...person, phones: ["1".repeat(51)], keepNumbers: true })).body.error).toBe("invalid_phone");
  });
});

describe("duplicate warnings", () => {
  it("warns, but still saves, when the phone or email already belongs to someone else", async () => {
    const { create } = await office();
    const first = await create(person);

    const res = await create({ kind: "person", name: "C. Example", phones: ["+27 82 123 4567"], email: "nandi@example.co.za" });

    expect(res.status).toBe(201);
    expect(res.body.warnings).toEqual([
      { field: "phone", value: "+27821234567", contactId: first.body.contact.id, contactName: "Nandi Example" },
      { field: "email", value: "nandi@example.co.za", contactId: first.body.contact.id, contactName: "Nandi Example" },
    ]);
  });

  it("does not warn about a contact's own details when editing it", async () => {
    const { h, cookie, create } = await office();
    const first = await create(person);

    const res = await h.call("PATCH", `/api/contacts/${first.body.contact.id}`, { ...person, name: "Nandi Example-Sample" }, cookie);

    expect(res.status).toBe(200);
    expect(res.body.contact.name).toBe("Nandi Example-Sample");
    expect(res.body.warnings).toEqual([]);
  });

  it("returns 404 when editing a contact that doesn't exist", async () => {
    const { h, cookie } = await office();
    expect((await h.call("PATCH", "/api/contacts/missing", person, cookie)).status).toBe(404);
  });
});

describe("finding a contact", () => {
  it.each(["0821234567", "082 123 4567", "+27 82 123 4567", "082 123", "4567"])("finds by phone typed as %s", async (q) => {
    const { create, search } = await office();
    await create(person);
    await create({ kind: "person", name: "Someone Else", phones: ["083 999 0000"] });

    expect((await search(q)).map((c: { name: string }) => c.name)).toEqual(["Nandi Example"]);
  });

  it("finds by part of the name or email, ignoring case", async () => {
    const { create, search } = await office();
    await create(person);

    expect((await search("example")).map((c: { name: string }) => c.name)).toEqual(["Nandi Example"]);
    expect((await search("NANDI@")).map((c: { name: string }) => c.name)).toEqual(["Nandi Example"]);
  });

  it("finds the people of a company by its name, after the company itself", async () => {
    const { create, search } = await office();
    const company = (await create({ kind: "organisation", name: "Seaview Rentals" })).body.contact;
    const agent = (await create({ ...person, name: "Aisha Testcase" })).body.contact;
    await create({ ...person, name: "Somebody Else" });
    await env.DB.prepare("INSERT INTO contact_company (contact_id, business_id, company_id) VALUES (?, 'happy-appliances', ?)").bind(agent.id, company.id).run();
    expect((await search("seaview")).map((c: { name: string }) => c.name)).toEqual(["Seaview Rentals", "Aisha Testcase"]);
  });

  it("returns nothing for a search shorter than 2 characters", async () => {
    const { create, search } = await office();
    await create(person);

    expect(await search("c")).toEqual([]);
  });

  it("opens a contact by id", async () => {
    const { h, cookie, create } = await office();
    const created = await create(person);

    const res = await h.call("GET", `/api/contacts/${created.body.contact.id}`, undefined, cookie);

    expect(res.body).toMatchObject({ name: "Nandi Example", phones: ["+27821234567"] });
    expect((await h.call("GET", "/api/contacts/missing", undefined, cookie)).status).toBe(404);
  });
});

describe("access", () => {
  it("is for Office users only", async () => {
    const { h, cookie } = await office();
    await h.call("POST", "/api/users", { name: "Tech", email: "tech@example.co.za", role: "technician" }, cookie);
    const tech = await h.signIn("tech@example.co.za");

    expect((await h.call("GET", "/api/contacts?q=nandi", undefined, tech)).status).toBe(403);
    expect((await h.call("POST", "/api/contacts", person, tech)).status).toBe(403);
  });
});
