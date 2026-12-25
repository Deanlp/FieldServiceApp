import { isPhone } from "./phone";

/** The link that opens WhatsApp on a person's chat with the text filled in. They press send there. Null for a number that isn't valid. */
export const whatsAppLink = (phone: string | null, text: string): string | null =>
  phone !== null && isPhone(phone) ? `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(text)}` : null;

/** A South African landline, which mostly has no WhatsApp. For other countries the number doesn't show it. */
const LANDLINE = /^\+27[1-5]/;

/** Which of somebody's numbers to message: the first valid one that isn't a landline, else another valid number, else the first as it was typed. */
export const numberToMessage = (phones: string[]): string | null =>
  phones.find((p) => isPhone(p) && !LANDLINE.test(p)) ?? phones.find(isPhone) ?? phones[0] ?? null;
