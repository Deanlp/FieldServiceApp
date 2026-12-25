import { describe, expect, it } from "vitest";
import { MAX_WORDING, MESSAGE_KINDS, messageKind, parseRand, rand, wordingProblem } from "../../src/domain/message-wording";

describe("the starting wording", () => {
  it.each(MESSAGE_KINDS.map((m) => [m.label, m] as const))("%s: uses only words the app can fill in", (_label, kind) => {
    expect(wordingProblem(kind, kind.text)).toBeNull();
    expect(kind.text.startsWith("Hi [name], ")).toBe(true);
  });

  it("names no business and no amount", () => {
    for (const { text } of MESSAGE_KINDS) expect(text).not.toMatch(/Happy|R ?\d/);
  });
});

describe("a new wording", () => {
  const booked = messageKind("booked")!;

  it("may leave words out, and use any that fit the message", () => {
    expect(wordingProblem(booked, "See you on [day], [name].")).toBeNull();
    expect(wordingProblem(booked, "See you soon!")).toBeNull();
  });

  it.each([
    ["a word that doesn't exist", "Hi [naam]", "[naam]"],
    ["a word of another message", "The fee is [fee]", "[fee]"],
    ["other capitals", "Hi [Name]", "[Name]"],
    ["an open bracket", "Hi [name, see you", "[name, see you"],
    ["a loose closing bracket", "Hi name], see you", "]"],
    ["empty brackets", "Hi []", "[]"],
  ])("is refused with %s", (_case, text, field) => {
    expect(wordingProblem(booked, text)).toEqual({ error: "unknown_field", field });
  });

  it("is refused when empty or too long", () => {
    expect(wordingProblem(booked, " \n ")).toEqual({ error: "wording_required" });
    expect(wordingProblem(booked, "x".repeat(MAX_WORDING))).toBeNull();
    expect(wordingProblem(booked, "x".repeat(MAX_WORDING + 1))).toEqual({ error: "wording_too_long" });
  });
});

describe("amounts", () => {
  it.each([
    ["123", 12300, "R123"], ["R123", 12300, "R123"], ["r 123.5", 12350, "R123.50"], ["1 234,05", 123405, "R1 234.05"], ["99999", 9999900, "R99 999"], ["0.50", 50, "R0.50"],
  ])("%s", (typed, cents, shown) => {
    expect(parseRand(typed)).toBe(cents);
    expect(rand(cents)).toBe(shown);
    expect(parseRand(shown)).toBe(cents); // what the settings show can be saved again as it stands
  });

  it.each(["", "0", "-5", "abc", "12.345", "1,234", "100000", "R", "12 or 13"])("refuses %j", (typed) => {
    expect(parseRand(typed)).toBeNull();
  });
});
