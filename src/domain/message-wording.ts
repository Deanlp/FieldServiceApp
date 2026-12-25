/**
 * The wording of the client messages (#35). The owner can change each one in Settings.
 * A word in square brackets is filled in from the job or the settings when the message is written (#41).
 * The business name goes on its own line under every message, so it isn't part of the wording.
 */

export interface MessageKind {
  key: string;
  label: string;
  /** Who it goes to unless the sender chooses otherwise, the first of them when that is one person. */
  roles: readonly ("atAddress" | "billing")[];
  /** What the app can fill in here, besides [name]. */
  fields: string[];
  /** The wording until the owner changes it. */
  text: string;
}

export const MESSAGE_KINDS = [
  {
    key: "received-client", label: "Job received, the client pays", roles: ["billing"], fields: ["appliance", "AR number", "fee"],
    text: "Hi [name], we have your [appliance] repair on our system. Your job number is [AR number]. The assessment fee is [fee]. The quote with our payment details is in your email. Once it's paid, we'll book your visit.",
  },
  {
    key: "received-partner", label: "Job received, a partner pays", roles: ["atAddress"], fields: ["appliance", "AR number", "partner"],
    text: "Hi [name], we have your [appliance] repair from [partner] on our system. Your job number is [AR number]. There's nothing for you to pay for the visit. We'll message you with the day.",
  },
  {
    key: "booked", label: "Visit booked", roles: ["atAddress"], fields: ["appliance", "AR number", "day", "technician"],
    text: "Hi [name], your visit for the [appliance] is booked for [day]. [technician] will be coming. We don't work with exact times, but we'll message you when we're on the way. Will someone be home?",
  },
  {
    key: "on-the-way", label: "On the way", roles: ["atAddress"], fields: ["appliance", "AR number", "technician", "business"],
    text: "Hi [name], it's [technician] from [business]. I'm on my way to you now for the [appliance].",
  },
  {
    key: "quote", label: "Quote ready", roles: ["billing"], fields: ["appliance", "AR number"],
    text: "Hi [name], we've checked your [appliance] and your quote is in your email. Job number [AR number]. Reply YES if you'd like us to go ahead. We order the parts once the quote is paid.",
  },
  {
    key: "parts-ordered", label: "Parts ordered", roles: ["atAddress"], fields: ["appliance", "AR number", "date"],
    text: "Hi [name], the parts for your [appliance] are ordered. We expect them around [date]. We'll message you as soon as they arrive.",
  },
  {
    key: "parts-delayed", label: "Parts delayed", roles: ["atAddress"], fields: ["appliance", "AR number", "date"],
    text: "Hi [name], the parts for your [appliance] are taking longer than we hoped. The new date is around [date]. Sorry about the wait.",
  },
  {
    key: "parts-arrived", label: "Parts arrived", roles: ["atAddress"], fields: ["appliance", "AR number"],
    text: "Hi [name], good news, the parts for your [appliance] are here. We'd like to come back and finish the job. Which days suit you this week?",
  },
  {
    key: "finished", label: "Job finished", roles: ["atAddress", "billing"], fields: ["appliance", "AR number", "short report", "cover period"],
    text: "Hi [name], your [appliance] is done. Here's what we did: [short report]. Our workmanship is covered for [cover period]. If anything seems wrong, reply here with [AR number].",
  },
] as const satisfies readonly MessageKind[];

export type MessageKey = (typeof MESSAGE_KINDS)[number]["key"];

/** Who a kind of message goes to, in words. */
export const goesTo = ({ roles }: MessageKind) =>
  roles.length > 1 ? "Person at the address, and the billing contact if that is someone else" : roles[0] === "billing" ? "Billing contact" : "Person at the address";

export const messageKind = (key: string): MessageKind | undefined => MESSAGE_KINDS.find((m) => m.key === key);

export const MAX_WORDING = 1000;

export type WordingProblem = { error: "wording_required" | "wording_too_long" } | { error: "unknown_field"; field: string };

/** What is wrong with a new wording, or null. A bracket that the app can't fill in would reach the client as it stands. */
export function wordingProblem(kind: MessageKind, text: string): WordingProblem | null {
  if (!text.trim()) return { error: "wording_required" };
  if (text.length > MAX_WORDING) return { error: "wording_too_long" };
  const known = new Set(["name", ...kind.fields].map((f) => `[${f}]`));
  const wrong = text.match(/\[[^\][]*\]?|\]/g)?.find((b) => !known.has(b));
  return wrong ? { error: "unknown_field", field: wrong.length > 40 ? `${wrong.slice(0, 40)}…` : wrong } : null;
}

/** "R700", "R1 250.50": how an amount reads in a message. */
export function rand(cents: number): string {
  const whole = String(Math.floor(cents / 100)).replace(/\B(?=(\d{3})+$)/g, " ");
  return `R${whole}${cents % 100 ? `.${String(cents % 100).padStart(2, "0")}` : ""}`;
}

/** Reads an amount as people type it: "700", "R700", "1 250,50". Null when it isn't an amount above zero and below R100 000. */
export function parseRand(typed: string): number | null {
  const m = typed.replace(/\s/g, "").match(/^R?(\d{1,5})(?:[.,](\d{1,2}))?$/i);
  const cents = m ? Number(m[1]) * 100 + Number((m[2] ?? "").padEnd(2, "0")) : 0;
  return cents > 0 ? cents : null;
}
