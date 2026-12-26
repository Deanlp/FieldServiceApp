import { describe, expect, it } from "vitest";
import { withoutClient } from "../../src/domain/without-client";

const about = {
  names: [{ name: "Marguerite van der Voorbeeld", isPerson: true }, { name: "Seaview Rentals", isPerson: false }],
  addresses: [{ line: "Unit 7, 22 Beacon Hill", suburb: "Milkwood" }],
};
const read = (text: string) => withoutClient(text, about);

describe("what a technician reads of somebody else's job", () => {
  it.each([
    ["Marguerite's oven trips the power", "[…]'s oven trips the power"],
    ["Spoke to MARGUERITE VAN DER VOORBEELD at the gate", "Spoke to […] at the gate"],
    ["Mrs Voorbeeld says it leaks", "Mrs […] says it leaks"],
    ["Seaview  Rentals pays", "[…] pays"],
    ["Go to 22 Beacon Hill, Milkwood", "Go to […]"],
    ["The flat in beacon hill", "The flat in […]"],
    ["Ring 082 555 0144 first", "Ring […] first"],
    ["Ring 0825550144 20 minutes before", "Ring […] 20 minutes before"],
    ["Ring +27 (0)82 555 0144 or +44 20 7946 0958", "Ring […] or […]"],
    ["Mail nandi@example.co.za the quote", "Mail […] the quote"],
    ["Gate code #4321, dog inside\nThe element is burnt", "[…]\nThe element is burnt"],
  ])("%j becomes %j", (text, left) => {
    expect(read(text)).toBe(left);
  });

  it.each([
    "Fitted 1 x 697690335 door seal, tested at 180 degrees",
    "Took the van to fetch the drum. Seaview is where the part was",
    "Error E5 on 2026-11-03, 230 V at the element",
  ])("%j stays as it is", (text) => {
    expect(read(text)).toBe(text);
  });
});
