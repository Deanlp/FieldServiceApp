import { isSaPhone } from "./phone";

/** The link that opens WhatsApp on a person's chat with the text filled in. They press send there. Null for a number that isn't valid. */
export const whatsAppLink = (phone: string | null, text: string): string | null =>
  phone !== null && isSaPhone(phone) ? `https://wa.me/${phone.slice(1)}?text=${encodeURIComponent(text)}` : null;

/** Which of somebody's numbers to message: a valid cell phone number, else another valid number, else the first as it was typed. */
export const numberToMessage = (phones: string[]): string | null =>
  phones.find((p) => isSaPhone(p) && /^\+27[678]/.test(p)) ?? phones.find(isSaPhone) ?? phones[0] ?? null;
