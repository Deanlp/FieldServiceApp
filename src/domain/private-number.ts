/** Numbers that the app never needs, and that shouldn't end up in a note: it warns when somebody types one. */

const ID = /(?<!\d)\d\d(\d\d)(\d\d) ?\d{4} ?[012]\d ?\d(?!\d)/g; // 800101 5009 08 7
const CARD = /(?<!\d)(?:\d{15,19}|\d{4}([ -])\d{4}\1\d{4}\1\d{4}(?:\1\d{3})?|\d{4}([ -])\d{6}\2\d{5})(?!\d)/g;
/** Only after a word for it: seven to eleven digits by themselves are more often a serial or part number. */
const ACCOUNT = /\b(?:account|acc|acct|rekening)\b[^\d\n]{0,25}(\d(?:[ -]?\d){6,10})(?![ -]?\d)/gi;

/** The check digit that every card number ends in. */
function isCard(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, d, i) => {
    const n = i % 2 ? Number(d) * 2 : Number(d);
    return total + (n > 9 ? n - 9 : n);
  }, 0);
  return sum % 10 === 0 && Number(digits) > 0;
}
const digitsOf = (s: string) => s.replace(/\D/g, "");
const isPhone = (digits: string) => /^(0|27)[1-8]\d{8}$/.test(digits);

/** What a number in the text looks like: "an ID number", "a card number" or "a bank account number". Null when there is none. */
export function privateNumberIn(text: string): string | null {
  for (const [, month, day] of text.matchAll(ID)) if (Number(month) >= 1 && Number(month) <= 12 && Number(day) >= 1 && Number(day) <= 31) return "an ID number";
  for (const [found] of text.matchAll(CARD)) if (isCard(digitsOf(found))) return "a card number";
  for (const [, found] of text.matchAll(ACCOUNT)) if (!isPhone(digitsOf(found!))) return "a bank account number";
  return null;
}
