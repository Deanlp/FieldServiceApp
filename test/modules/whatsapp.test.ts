import { describe, expect, it } from "vitest";
import { blanks, greetSomebodyElse } from "../../src/domain/client-messages";
import { numberToMessage, whatsAppLink } from "../../src/domain/whatsapp";

describe("the link that opens WhatsApp", () => {
  it.each([
    ["line breaks", "Hi Nandi,\n\nwe're done.\n\nHappy Appliances"],
    ["apostrophes and quotes", `It's the client's "old" one, and won’t start`],
    ["accents", "Môre Zoë, José se yskas is reg. Siyabonga, Lwandlé"],
    ["emoji", "All done 👍🏽 🎉"],
    ["signs that mean something in a link", "R1 250 + 15% = more? See #4 & call; a/b\\c <b> [day]"],
    ["spaces at the end and a tab", "A\tB  "],
  ])("keeps %s", (_, text) => {
    const link = whatsAppLink("+27825550101", text)!;
    expect(link.startsWith("https://wa.me/27825550101?text=")).toBe(true);
    const url = new URL(link);
    expect([url.origin, url.pathname, url.searchParams.get("text"), url.hash]).toEqual(["https://wa.me", "/27825550101", text, ""]);
  });

  it.each([null, "", "072 555 014 (old)", "0825550101", "+44 20 7946 0958", "+44020794609", "+27825550101?x=1"])("isn't there for %s", (phone) => {
    expect(whatsAppLink(phone, "Hi")).toBeNull();
  });

  it("opens the chat of a number from another country", () => {
    expect(whatsAppLink("+442079460958", "Hi")).toBe("https://wa.me/442079460958?text=Hi");
  });

  it.each<[string, string[], string | null]>([
    ["a number from another country before a landline here", ["+27215550000", "+442079460958"], "+442079460958"],
    ["the first of two that both can have WhatsApp", ["+442079460958", "+27825550101"], "+442079460958"],
    ["a cell phone before a landline", ["+27215550000", "+27825550101"], "+27825550101"],
    ["a landline when that is all there is", ["+27215550000"], "+27215550000"],
    ["a valid number before one to check", ["072 555 014 (old)", "+27215550000"], "+27215550000"],
    ["the one to check when there is no other", ["072 555 014 (old)"], "072 555 014 (old)"],
    ["nothing", [], null],
  ])("goes to %s", (_, phones, chosen) => expect(numberToMessage(phones)).toBe(chosen));
});

describe("sending a changed text to somebody else", () => {
  const original = "Hi Nandi, your oven is done.\n\nHappy Appliances";
  it.each<[string, string, string | null, string | null, string]>([
    ["only the greeting changes", "Hi Nandi, your oven is done. Nandi's gate was open.", "Nandi", "Peter", "Hi Peter, your oven is done. Nandi's gate was open."],
    ["another greeting", "Good morning, dear Nandi! All done.", "Nandi", "Mrs Example", "Good morning, dear Mrs Example! All done."],
    ["a greeting that was taken out", "Your oven is done. Please ask Nandi for the slip.", "Nandi", "Peter", "Your oven is done. Please ask Nandi for the slip."],
    ["a name inside another word", "Hi Nandile, done.", "Nandi", "Peter", "Hi Nandile, done."],
    ["bold in WhatsApp", "Hi *Nandi*, done", "Nandi", "Peter", "Hi *Peter*, done"],
    ["a name with signs in it", "Hi Nandi, done", "Nandi", "A & B (Pty) $& Ltd", "Hi A & B (Pty) $& Ltd, done"],
    ["to somebody without a name", "Hi Nandi, done", "Nandi", null, "Hi [name], done"],
  ])("%s", (_, changed, from, to, expected) => expect(greetSomebodyElse(changed, original, from, to)).toBe(expected));

  it("from a company, from nobody, and with the name further on in the wording", () => {
    expect(greetSomebodyElse("Hi A.B (Pty) Ltd, done!", "Hi A.B (Pty) Ltd, done", "A.B (Pty) Ltd", "Zoë")).toBe("Hi Zoë, done!");
    expect(greetSomebodyElse("Hi [name], done!", "Hi [name], done", null, "Zoë")).toBe("Hi Zoë, done!");
    expect(greetSomebodyElse("Good day! Thank you for choosing us, Nandi. Bye", "Good day. Thank you for choosing us, Nandi.", "Nandi", "Zoë")).toBe("Good day! Thank you for choosing us, Zoë. Bye");
    expect(greetSomebodyElse("Good day, ask Nandi", "Good day", "Nandi", "Zoë")).toBe("Good day, ask Nandi");
  });

  it("knows what is still to be filled in, and leaves the sender's own brackets", () => {
    expect(blanks("On [day] with [technician], or [day]. The code is [E4], [AR number]")).toEqual(["[day]", "[technician]", "[AR number]"]);
    expect(blanks("Nothing here")).toEqual([]);
  });
});
