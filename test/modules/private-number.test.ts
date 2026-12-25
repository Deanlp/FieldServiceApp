import { describe, expect, it } from "vitest";
import { privateNumberIn } from "../../src/domain/private-number";

/** Every number here is made up, or a well-known test number of the card companies. */
describe("a number that doesn't belong in a note", () => {
  it.each([
    ["Client's ID is 8001015009087.", "an ID number"],
    ["ID 800101 5009 08 7", "an ID number"],
    ["ID 800101 5009 087, call first", "an ID number"],
    ["Paid with 4111 1111 1111 1111", "a card number"],
    ["4111-1111-1111-1111 exp 01/30", "a card number"],
    ["amex 3782 822463 10005", "a card number"],
    ["card 5555555555554444", "a card number"],
    ["Refund to account 62000000001", "a bank account number"],
    ["Bank acc no: 1234 567 890", "a bank account number"],
    ["Rekening 000123456", "a bank account number"],
  ])("%s", (text, found) => expect(privateNumberIn(text)).toBe(found));

  it.each([
    "",
    "The oven trips the power. Error 5009 08.",
    "Call 082 123 4567 or +27 82 123 4567",
    "Call 0821234567 0835550122",
    "The account holder is on 082 123 4567",
    "Serial number 1234567890123", // the 34th of the month
    "Barcode 8001755009087", // the 17th month
    "Ticket 000123, part 000111222333, quantity 2",
    "Meter 4111111111111112", // the check digit is wrong
    "On account of the smell, 2 visits",
    "0000000000000000",
  ])("nothing in: %s", (text) => expect(privateNumberIn(text)).toBeNull());
});
