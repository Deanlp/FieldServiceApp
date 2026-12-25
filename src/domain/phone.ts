/**
 * South African phone numbers. Accepts what people type ("082 123 4567",
 * "0821234567", "+27 82 123 4567", "27821234567") and returns E.164
 * ("+27821234567"), or null if it isn't a valid SA number.
 */
export function normaliseSaPhone(input: string): string | null {
  const trimmed = input.trim();
  if (!/^[+\d\s()\-.]+$/.test(trimmed)) return null;
  const digits = trimmed.replace(/\D/g, "");
  let subscriber: string;
  if (trimmed.startsWith("+")) {
    if (!digits.startsWith("27")) return null;
    subscriber = digits.slice(2);
  } else if (digits.startsWith("27") && digits.length === 11) {
    subscriber = digits.slice(2);
  } else if (digits.startsWith("0")) {
    subscriber = digits.slice(1);
  } else {
    return null;
  }
  return /^[1-8]\d{8}$/.test(subscriber) ? `+27${subscriber}` : null;
}

/** The country codes in use (ITU E.164), South Africa's own left out. */
const COUNTRY = "1|7|20|21[12368]|2[234]\\d|25[0-8]|26\\d|29[01789]|3[0-469]|35\\d|37[0-8]|38[0-35-79]|4[013-9]|42[013]|5[1-8]|50\\d|59\\d|6[0-6]|67[02-9]|68[0-35-9]|69[0-2]|8[1246]|85[02356]|88[06]|9[0-58]|96[0-8]|97[0-7]|99[2-68]";
/** Where a number still starts with 0 after the country code. Anywhere else that 0 is a mistake. */
const KEEPS_ZERO = /^(39|378|225|241|242)$/;
const OVERSEAS = new RegExp(`^(${COUNTRY})(\\d+)$`);

/** The country code and the rest of a number from another country: "442079460958" is 44 and 2079460958. Null when it can't be one. */
function overseas(digits: string): [code: string, rest: string] | null {
  const [, code, rest] = OVERSEAS.exec(digits) ?? [];
  if (!code || !rest || digits.length < 8 || digits.length > 15) return null;
  if (code === "1" ? !/^[2-9]\d{2}[2-9]\d{6}$/.test(rest) : rest.startsWith("0") && !KEEPS_ZERO.test(code)) return null;
  return [code, rest];
}

/**
 * Any number that can be called or messaged from here, in the form the app keeps. One from another country
 * needs its country code: "+44 20 7946 0958", "0044 20 7946 0958" and "+44 (0)20 7946 0958" are all "+442079460958".
 */
export function normalisePhone(input: string): string | null {
  const own = normaliseSaPhone(input);
  if (own) return own;
  const typed = input.trim();
  if (!/^(\+|00)[\d\s()\-.]+$/.test(typed)) return null;
  const digits = typed.replace("(0)", "").replace(/\D/g, "").replace(typed.startsWith("+") ? "" : /^00/, "");
  return overseas(digits) ? `+${digits}` : digits.startsWith("27") ? normaliseSaPhone(`+${digits}`) : null;
}

/** Whether this is a valid number in the form the app keeps, "+27821234567" or "+442079460958". */
export const isPhone = (value: string) => normalisePhone(value) === value;

/** Whether this is a valid South African number in the form the app keeps, "+27821234567". */
export const isSaPhone = (value: string) => normaliseSaPhone(value) === value;

/** As people read it: "082 123 4567", or "+44 207 946 0958" for another country. One that isn't valid stays as it was typed. */
export function displayPhone(phone: string): string {
  if (!isPhone(phone)) return phone;
  if (isSaPhone(phone)) return nationalForm(phone).replace(/^(.{3})(.{3})/, "$1 $2 ");
  const [code, rest] = overseas(phone.slice(1))!;
  return `+${code} ${rest.replace(/(\d{3})(?=\d{2})/g, "$1 ")}`;
}

/** "+27821234567" -> "0821234567". Only for a South African number. */
export function nationalForm(e164: string): string {
  return `0${e164.slice(3)}`;
}

/** Digits a person typed while searching, in national form where we can tell ("+27 82…" -> "082…"). */
export function searchDigits(input: string): string {
  const digits = input.replace(/\D/g, "").replace(/^00/, ""); // "0044…" is "+44…"
  return input.trim().startsWith("+27") || (digits.startsWith("27") && digits.length >= 4) ? `0${digits.slice(2)}` : digits;
}
