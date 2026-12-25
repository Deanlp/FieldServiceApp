import { describe, expect, it } from "vitest";
import { displayPhone, isPhone, isSaPhone, normalisePhone } from "../../src/domain/phone";

/** The numbers from other countries are the ones that those countries keep free for films and examples, or can't exist. */
describe("a phone number", () => {
  it.each([
    ["082 555 0101", "+27825550101", "082 555 0101"],
    ["+27 (0)82 555 0101", "+27825550101", "082 555 0101"],
    ["0027 82 555 0101", "+27825550101", "082 555 0101"],
    ["+44 20 7946 0958", "+442079460958", "+44 207 946 0958"],
    ["0044 20 7946 0958", "+442079460958", "+44 207 946 0958"],
    ["+44 (0)20 7946 0958", "+442079460958", "+44 207 946 0958"],
    ["+1 202-555-0123", "+12025550123", "+1 202 555 0123"],
    ["+61 491 570 006", "+61491570006", "+61 491 570 006"],
    ["+39 06 0000 0000", "+390600000000", "+39 060 000 0000"],
    ["+264 81 000 0000", "+264810000000", "+264 810 000 000"],
  ])("%s is kept as %s and reads %s", (typed, kept, reads) => {
    expect([normalisePhone(typed), displayPhone(kept), normalisePhone(reads)]).toEqual([kept, reads, kept]);
    expect([isPhone(kept), isSaPhone(kept)]).toEqual([true, kept.startsWith("+27")]);
  });

  it.each([
    ["no country code", "20 7946 0958"],
    ["a country code without + or 00", "44 20 7946 0958"],
    ["a 0 that belongs to the number at home", "+44 020 7946 0958"],
    ["a country code that isn't in use", "+999 20 7946 0958"],
    ["another one", "+210 20 7946 0958"],
    ["too short", "+44 2079"],
    ["too long", "+44 2079 4609 5812 345"],
    ["a North American number with a digit missing", "+1 202 555 012"],
    ["a South African number with a digit missing", "+27 82 555 010"],
    ["a word in it", "+44 20 7946 0958 (work)"],
    ["nothing", ""],
    ["only a plus", "+"],
  ])("isn't valid with %s, and stays as it was typed", (_, typed) => {
    expect([normalisePhone(typed), isPhone(typed), displayPhone(typed)]).toEqual([null, false, typed]);
  });
});
