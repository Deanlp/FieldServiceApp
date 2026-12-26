import { describe, expect, it } from "vitest";
import { serialKey } from "../../src/domain/serial-number";

describe("a serial number as it is matched", () => {
  it.each([["SN 123-45", "SN12345"], ["sn12345", "SN12345"], [" 0000.604/7 ", "00006047"], ["abc\u2013123", "ABC123"], ["S/N: 00123", "SN00123"]])("%j is %s", (typed, key) => {
    expect(serialKey(typed)).toBe(key);
  });

  it.each(["N/A", "n.a.", "unknown", "None", "not visible", "TBC", "-", "?", "", " ", "0", "00000", "SN 000000", "123", "SN 1234", "XXXX", null, undefined])("%j says nothing", (typed) => {
    expect(serialKey(typed)).toBeNull();
  });
});
