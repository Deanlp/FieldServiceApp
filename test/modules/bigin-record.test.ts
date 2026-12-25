import { describe, expect, it } from "vitest";
import { copiedAddress, copiedContact } from "../../src/domain/bigin-record";

const EMPTY = { id: "1", First_Name: null, Last_Name: "Example", Account_Name: null, Mobile: null, Phone: null, Home_Phone: null, Email: null, Mailing_Street: null, Mailing_City: null, Mailing_State: null, Mailing_Zip: null, Mailing_Country: null, Description: null };
const person = (fields: object) => copiedContact("Contacts", { ...EMPTY, ...fields });

describe("a contact from Bigin", () => {
  it("brings the name, numbers, email, address, notes and company", () => {
    expect(
      person({ First_Name: " Nandi ", Account_Name: { name: "Milkwood Rentals", id: "77" }, Mobile: "082 555 0101", Phone: "+27825550101", Home_Phone: "021 555 0101", Email: "Nandi@Home.example", Mailing_Street: "14 Kettle Lane", Mailing_City: "Milkwood", Description: "Two dogs.\nRing twice." }),
    ).toEqual({
      biginId: "1", kind: "person", name: "Nandi Example", phones: ["+27825550101", "+27215550101"], email: "nandi@home.example",
      address: { line: "14 Kettle Lane", suburb: "Milkwood" }, notes: "Two dogs.\nRing twice.", companyBiginId: "77",
    });
  });

  it("copes with an empty record", () => {
    expect(person({ Last_Name: null })).toEqual({ biginId: "1", kind: "person", name: "", phones: [], email: null, address: null, notes: null, companyBiginId: null });
  });

  it.each([
    ["\u202a+27 82 555 0101\u202c", ["+27825550101"]], // pasted from WhatsApp, with marks nobody can see
    ["082 555 0101 / 021 555 0101", ["+27825550101", "+27215550101"]],
    ["082 555 0101 or 0835550122", ["+27825550101", "+27835550122"]],
    ["082 555 0101 (wife)", ["082 555 0101 (wife)"]],
    ["082 555 010", ["082 555 010"]],
    ["082 555 0101 / 123", ["082 555 0101 / 123"]],
    ["+44 20 7946 0958 / 082 555 0101", ["+442079460958", "+27825550101"]],
    ["44 20 7946 0958", ["44 20 7946 0958"]],
    ["  ", []],
  ])("reads the number %s", (typed, phones) => {
    expect(person({ Mobile: typed }).phones).toEqual(phones);
  });
});

it("a company from Bigin becomes an organisation", () => {
  expect(copiedContact("Accounts", { id: "9", Account_Name: "Milkwood Rentals", Phone: "021 555 0101", Billing_Street: "2 Lantern Road", Billing_City: "Milkwood", Billing_State: null, Billing_Code: null, Billing_Country: "South Africa", Description: null })).toEqual({
    biginId: "9", kind: "organisation", name: "Milkwood Rentals", phones: ["+27215550101"], email: null, address: { line: "2 Lantern Road", suburb: "Milkwood" }, notes: null, companyBiginId: null,
  });
});

describe("the address", () => {
  const address = (street: string | null, city: string | null = null, state: string | null = null, code: string | null = null, country: string | null = null) => copiedAddress({ street, city, state, code, country });
  it("fills the suburb only when Bigin has it apart", () => {
    expect(address("14 Kettle Lane,", "Milkwood", null, null, "South Africa")).toEqual({ line: "14 Kettle Lane", suburb: "Milkwood" });
    expect(address("14 Kettle Lane, Milkwood")).toEqual({ line: "14 Kettle Lane, Milkwood", suburb: "" });
    expect(address("14 Kettle Lane, Milkwood", "Cape Town")).toEqual({ line: "14 Kettle Lane, Milkwood, Cape Town", suburb: "" });
    expect(address(null, "Milkwood")).toEqual({ line: "Milkwood", suburb: "" });
  });
  it("drops nothing", () => {
    expect(address("Unit 4\n14 Kettle Lane", "Milkwood", "Western Cape", "0001", "Namibia")).toEqual({ line: "Unit 4 14 Kettle Lane, Western Cape, 0001, Namibia", suburb: "Milkwood" });
    expect(address(null, null, null, null, "South Africa")).toBeNull();
  });
});
