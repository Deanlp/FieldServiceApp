import { displayPhone } from "./phone";
import { photoName, type PhotoKind } from "./photo";
import { jobRef } from "./job-number";

/** Everything that the app has about one person, as the server gives it. */
export interface PersonFile {
  person: { name: string; phones: string[]; email: string | null; addresses: { line: string; suburb: string }[]; notes: string | null; company: string | null };
  changes: { at: number; note: string }[];
  messages: { number: number; at: number; phone: string; text: string }[];
  jobs: {
    id: string; number: number; status: string; createdAt: number; closedOn: string | null; reason: string | null; address: string; gateCode: string | null; isAtAddress: boolean; pays: boolean;
    appliance: string; serialNumber: string | null; purchaseDate: string | null; problem: string; partner: string | null; reference: string | null; report: string | null;
    visits: { date: string; done: boolean; result: string | null; report: string | null }[];
    parts: { what: string; quantity: number; status: string }[];
    books: { kind: string; number: string }[];
    history: { at: number; note: string }[];
    photos: { id: string; kind: string | null; at: number; type: string }[];
    files: { id: string; name: string }[];
  }[];
  /** The full backup of Bigin is still here, and may hold them too. */
  inBackup: boolean;
}

const day = (ms: number) => new Date(ms + 2 * 3_600_000).toISOString().slice(0, 10);
const time = (ms: number) => new Date(ms + 2 * 3_600_000).toISOString().slice(0, 16).replace("T", " ");
const EXTENSION: Record<string, string> = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp", "image/gif": "gif" };

/** What each photo and file is called in the zip, by its id. */
export function namesInZip(job: PersonFile["jobs"][number]): Record<string, string> {
  const folder = jobRef(job.number);
  return Object.fromEntries([
    ...job.photos.map((p, i) => [p.id, `${folder}/photo ${i + 1}.${EXTENSION[p.type] ?? "jpg"}`]),
    ...job.files.map((f, i) => [f.id, `${folder}/file ${i + 1} ${f.name.replace(/[^\p{L}\p{N}._ -]/gu, "_").slice(-80)}`]),
  ]);
}

/**
 * The same in plain words, to give to the person. It is plain text, so that whoever sends it can first take out what is about somebody else.
 * The app adds no name of its staff or of anybody else on the same job. The history and what somebody typed can hold one.
 */
export function personInWords(file: PersonFile, today: string): string {
  const { person: p, jobs } = file;
  const out: string[] = [];
  const line = (label: string, value: string | null | undefined) => void (value && out.push(`${label}: ${value}`));
  const block = (title: string, lines: string[]) => void (lines.length && out.push("", title, ...lines));
  const indent = (text: string) => text.replace(/\r?\n/g, "\n    ");
  out.push(`Everything the app has about ${p.name}`, `Made on ${today}`, "");
  line("Name", p.name);
  line("Phone", p.phones.map(displayPhone).join(", "));
  line("Email", p.email);
  line("Address", p.addresses.map((a) => [a.line, a.suburb].filter(Boolean).join(", ")).join("; "));
  line("Company", p.company);
  line("Notes", p.notes && indent(p.notes));
  block("What changed in these details", file.changes.map((e) => `- ${time(e.at)}: ${indent(e.note)}`));
  block("Messages that were opened in WhatsApp", file.messages.map((m) => `- ${time(m.at)}, about ${jobRef(m.number)}, to ${displayPhone(m.phone)}:\n    ${indent(m.text)}`));
  for (const j of jobs) {
    out.push("", "", `Job ${jobRef(j.number)}`);
    line("Status", [j.status, j.reason].filter(Boolean).join(", "));
    line("Made on", day(j.createdAt));
    line("Closed on", j.closedOn);
    line("Part in this job", [j.isAtAddress && "contact at the address", j.pays && "billing contact"].filter(Boolean).join(" and "));
    line("Address", j.address);
    line("Gate code", j.gateCode);
    line("Appliance", j.appliance);
    line("Serial number", j.serialNumber);
    line("Bought on", j.purchaseDate);
    line("Problem", indent(j.problem));
    line("Partner", j.partner);
    line("Own reference", j.reference);
    line("Report in Bigin", j.report && indent(j.report));
    block("Visits", j.visits.map((v) => `- ${v.date}: ${[v.done ? v.result ?? "Done" : "Planned", v.report && indent(v.report)].filter(Boolean).join(". ")}`));
    block("Parts", j.parts.map((x) => `- ${x.quantity} x ${x.what}, ${x.status.toLowerCase()}`));
    block("In Zoho Books", j.books.map((b) => `- ${b.kind} ${b.number}`));
    const names = namesInZip(j);
    block("Photos and files", [...j.photos.map((x) => `- ${names[x.id]}: ${x.kind ? photoName(x.kind as PhotoKind) : "a photo"}, ${day(x.at)}`), ...j.files.map((f) => `- ${names[f.id]}`)]);
    block("History", j.history.map((e) => `- ${time(e.at)}: ${indent(e.note)}`));
  }
  if (jobs.length === 0) out.push("", "No jobs.");
  return `${out.join("\r\n").replace(/(?<!\r)\n/g, "\r\n")}\r\n`;
}
