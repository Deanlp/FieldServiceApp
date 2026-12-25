import { normaliseSaPhone } from "./phone";

/** Bigin's two modules that hold contacts. Its screens call Accounts "Companies". */
export type ContactModule = "Accounts" | "Contacts";
/** And the two that hold jobs and visits (src/domain/bigin-job.ts). */
export type BiginModule = ContactModule | "Pipelines" | "Events";

/** A record as Bigin's API gives it: a value per field name, null when empty. */
export type BiginRecord = Record<string, unknown> & { id: string };

/** The fields the copy reads, named as in Bigin's own field list. */
export const BIGIN_FIELDS: Record<BiginModule, string[]> = {
  Contacts: [
    "First_Name", "Last_Name", "Account_Name", "Mobile", "Phone", "Home_Phone", "Email",
    "Mailing_Street", "Mailing_City", "Mailing_State", "Mailing_Zip", "Mailing_Country", "Description", "Modified_Time",
  ],
  Accounts: ["Account_Name", "Phone", "Billing_Street", "Billing_City", "Billing_State", "Billing_Code", "Billing_Country", "Description", "Modified_Time"],
  Pipelines: [
    "Deal_Name", "Job_Number", "Stage", "Contact_Name", "Account_Name", "Client", "SMEG_Ticket_Number", "Warranty",
    "Type", "Make", "Model", "Serial_Number", "Description", "ServiceReport", "Created_Time", "Modified_Time",
  ],
  Events: [
    "Event_Title", "Related_To", "Start_DateTime", "Owner", "Repair_Status", "ServiceREport", "Reported_Issue", "Visual_Condition", "Error_Codes",
    "Tech_Component_Testing", "Primary_Cause_of_Failure", "Secondary_Damage", "Required_Parts", "Modified_Time",
  ],
};

/** What one Bigin record becomes here. */
export interface CopiedContact {
  biginId: string;
  kind: "person" | "organisation";
  /** Empty when Bigin has none. */
  name: string;
  email: string | null;
  /** In +27 form, or as typed in Bigin when it isn't a valid South African number. */
  phones: string[];
  address: { line: string; suburb: string } | null;
  notes: string | null;
  companyBiginId: string | null;
}

/** Marks that phones and WhatsApp add around a pasted number, which nobody can see. */
const INVISIBLE = /[\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g;
export const plain = (v: unknown) => (typeof v === "string" ? v.replace(INVISIBLE, "").trim() : "");
export const line = (v: unknown) => plain(v).replace(/\s+/g, " ").replace(/^[\s,]+|[\s,]+$/g, "");

/** One field may hold two numbers, "082 123 4567 / 021 555 0101". They are split only when every part is a valid number. */
function numbersIn(text: string): string[] {
  if (!text) return [];
  const whole = normaliseSaPhone(text);
  if (whole) return [whole];
  const parts = text.split(/[/,;&|]|\bor\b/i).map((p) => normaliseSaPhone(p.trim()));
  return parts.every((p) => p !== null) ? (parts as string[]) : [text];
}

/** A city's name says nothing about the suburb, so it can't go in the suburb by itself. */
const CITIES = new Set(["cape town", "cpt", "city of cape town", "kaapstad", "johannesburg", "jhb", "pretoria", "tshwane", "durban", "gqeberha", "port elizabeth", "bloemfontein", "east london"]);
const HOME = new Set(["south africa", "za", "rsa", "sa"]);

/**
 * Street and suburb, when Bigin has both apart. Otherwise all of it goes in the street line.
 * Nothing is left out but the country when that is South Africa.
 */
export function copiedAddress(a: { street: unknown; city: unknown; state: unknown; code: unknown; country: unknown }): CopiedContact["address"] {
  const [street, city, state, code] = [line(a.street), line(a.city), line(a.state), line(a.code)];
  const country = HOME.has(line(a.country).toLowerCase()) ? "" : line(a.country);
  const join = (...parts: string[]) => parts.filter(Boolean).join(", ");
  if (!join(street, city, state, code, country)) return null;
  if (street && city && !CITIES.has(city.toLowerCase())) return { line: join(street, state, code, country), suburb: city };
  return { line: join(street, city, state, code, country), suburb: "" };
}

export function copiedContact(module: ContactModule, r: BiginRecord): CopiedContact {
  const person = module === "Contacts";
  const company = person ? (r.Account_Name as { id?: unknown } | null | undefined) : null;
  const phones = (person ? [r.Mobile, r.Phone, r.Home_Phone] : [r.Phone]).flatMap((p) => numbersIn(line(p)));
  return {
    biginId: String(r.id),
    kind: person ? "person" : "organisation",
    name: person ? line([plain(r.First_Name), plain(r.Last_Name)].join(" ")) : line(r.Account_Name),
    email: (person && line(r.Email).toLowerCase()) || null,
    phones: [...new Set(phones)],
    address: person
      ? copiedAddress({ street: r.Mailing_Street, city: r.Mailing_City, state: r.Mailing_State, code: r.Mailing_Zip, country: r.Mailing_Country })
      : copiedAddress({ street: r.Billing_Street, city: r.Billing_City, state: r.Billing_State, code: r.Billing_Code, country: r.Billing_Country }),
    notes: plain(r.Description) || null,
    companyBiginId: company?.id ? String(company.id) : null,
  };
}
