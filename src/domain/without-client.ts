/** Whoever a text may be about. */
export interface About {
  names: { name: string; isPerson: boolean }[];
  addresses: { line: string; suburb: string }[];
}

const GONE = "[…]";
const EMAIL = /[^\s@<>()]+@[^\s@<>()]+\.[^\s@<>()]+/g;
/** Ten digits from a 0, or nine after 27, however they are spaced. A part number that looks like that goes too. */
const PHONE = /(?<!\d)\(?(?:\+?27|0027|0)[\s().-]{0,3}(?:0\)\s?)?[1-8](?:[\s().-]{0,3}\d){8}(?!\d)/g;
const OVERSEAS = /(?:\+|(?<!\d)00)\d(?:[\s().-]{0,3}\d){7,14}/g;
/** What follows on the same line can be the code. */
const CODE = /\b(?:gate|access|alarm|security|entry|hek)[ -]?(?:code|kode|pin)\b[^\n]*/gi;
/** Parts of a name that are ordinary words by themselves. */
const ORDINARY = new Set(["van", "der", "den", "and", "the", "mrs", "miss"]);

/**
 * What somebody wrote on a Job, for a Technician who may not know whose Job it was: without the names and addresses that the app
 * has for it, phone numbers, email addresses and gate codes. A name that is only in the text itself can't be told from any other word.
 */
export function withoutClient(text: string, about: About): string {
  const words = new Set<string>();
  const add = (w: string, shortest = 3) => {
    if (w.trim().length >= shortest && /\p{L}/u.test(w)) words.add(w.trim());
  };
  for (const { name, isPerson } of about.names) {
    add(name, 2);
    if (isPerson) for (const part of name.split(/[\s,]+/)) if (!ORDINARY.has(part.toLowerCase())) add(part);
  }
  for (const { line, suburb } of about.addresses) {
    add(line);
    add(suburb);
    for (const part of line.split(",")) {
      add(part, 4);
      add(part.trim().replace(/^\d+\s*[a-z]?\s+/i, ""), 4); // "Kettle Lane" of "14 Kettle Lane"
    }
  }
  let out = text.replace(EMAIL, GONE).replace(CODE, GONE).replace(PHONE, GONE).replace(OVERSEAS, GONE);
  const longestFirst = [...words].sort((a, b) => b.length - a.length).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/\s+/g, "\\s+"));
  if (longestFirst.length) out = out.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?:${longestFirst.join("|")})(?![\\p{L}\\p{N}])`, "giu"), GONE);
  return out.replace(/\[…\](?:[ ,]*\[…\])+/g, GONE);
}
