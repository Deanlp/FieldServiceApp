import type { BookDocument } from "../../src/domain/book-link";
import type { BookKind } from "../../src/domain/book-number";
import { CrmError, DistanceError, LedgerError, type Adapters, type BiginFile, type BiginNote, type LedgerContact, type LedgerItem, type OutgoingEmail } from "../../src/worker/adapters";
import type { BiginModule, BiginRecord } from "../../src/domain/bigin-record";
import type { NoteQuestion } from "../../src/domain/job-note";
import { FEATURES, type Features } from "../../src/domain/features";
import type { Deps } from "../../src/worker/app";

/**
 * Recording fakes for every outside system. Tests inspect `.calls` to see what
 * the app tried to send, without anything leaving the machine.
 */
export function fakeAdapters(features: Partial<Features> = {}) {
  const sentEmails: OutgoingEmail[] = [];

  // Maps (Geoapify): every address is 12.3 km out and 12.7 km back unless a test sets its own legs.
  const distanceLookups: { base: string; address: string }[] = [];
  const distanceFailures: DistanceError[] = [];
  const maps = {
    defaultLegs: { outboundKm: 12.3, returnKm: 12.7 },
    /** Legs for a particular service address, keyed by the full address text the app sends. */
    legs: new Map<string, { outboundKm: number; returnKm: number }>(),
    failNext(count = 1, { retryable = true, message = "Geoapify: Service unavailable" } = {}) {
      distanceFailures.push(...Array.from({ length: count }, () => new DistanceError(message, retryable)));
    },
  };

  // Zoho Books: an in-memory ledger. `contacts` is what Zoho would hold; `ledgerCalls` records every call.
  type LedgerCall = { op: "find" | "create" | "update" | "listItems"; contactId?: string; contact?: LedgerContact };
  const ledgerCalls: LedgerCall[] = [];
  const ledgerContacts = new Map<string, LedgerContact & { personId: string }>();
  const ledger = {
    contacts: ledgerContacts,
    items: [] as LedgerItem[],
    /** The next `count` calls fail. Retryable failures look like a Zoho outage; others like a rejected request. */
    failNext(count = 1, { retryable = true, message = "Zoho Books: Service unavailable" } = {}) {
      failures.push(...Array.from({ length: count }, () => new LedgerError(message, retryable)));
    },
    /** Puts a contact straight into Zoho, as if someone had created it there. */
    seed(contact: LedgerContact) {
      const id = `zc_${ledgerContacts.size + 1}`;
      ledgerContacts.set(id, { ...contact, personId: `zp_${id}` });
      return id;
    },
  };
  const failures: LedgerError[] = [];

  // Bigin: records as its API gives them, a page at a time and the newest change first. `crmCalls` records every page asked for.
  type CrmCall = { module: BiginModule; since: number | null; token: string | null } | { deleted: BiginModule; page: number };
  const crmCalls: CrmCall[] = [];
  const crmRecords: Record<BiginModule, Map<string, BiginRecord>> = { Accounts: new Map(), Contacts: new Map(), Pipelines: new Map(), Events: new Map() };
  const crmDeleted: Record<BiginModule, string[]> = { Accounts: [], Contacts: [], Pipelines: [], Events: [] };
  const crmFailures: CrmError[] = [];
  let nextCrmId = 1;
  const iso = (ms: number) => new Date(ms).toISOString();
  const bigin = {
    pageSize: 200,
    /** Null: the way to the next page never runs out. */
    tokenDays: 1 as number | null,
    failNext(count = 1, { retryable = true, message = "Bigin: Internal server error (INTERNAL_ERROR)" } = {}) {
      crmFailures.push(...Array.from({ length: count }, () => new CrmError(message, retryable)));
    },
    /** Somebody adds a record in Bigin. */
    add(module: BiginModule, fields: Record<string, unknown>) {
      const id = `b${String(nextCrmId++).padStart(5, "0")}`;
      crmRecords[module].set(id, { id, Modified_Time: iso(now), ...fields });
      return id;
    },
    /** Somebody deletes a record in Bigin. */
    remove(module: BiginModule, id: string) {
      crmRecords[module].delete(id);
      crmDeleted[module].push(id);
    },
    /** Somebody changes a record in Bigin. */
    change(module: BiginModule, id: string, fields: Record<string, unknown>) {
      crmRecords[module].set(id, { ...crmRecords[module].get(id)!, Modified_Time: iso(now), ...fields });
    },
  };
  const crmMaybeFail = () => {
    const f = crmFailures.shift();
    if (f) throw f;
  };
  // Everything in Bigin for the backup: its files, and what each of its lists holds. `archiveCalls` records every question.
  const archiveCalls: string[] = [];
  const archive = {
    ready: true,
    pageSize: 200,
    /** How many times Bigin says that it is still making a list. */
    busyFor: 1,
    files: new Map<string, BiginFile & { bytes: Uint8Array | null }>(),
    notes: [] as BiginNote[],
    /** What Bigin says it has of a kind, where that isn't what it exports. */
    counts: {} as Record<string, number>,
    failures: [] as CrmError[],
    /** Somebody adds a file to a record in Bigin. With `size`, Bigin says another size than it has. */
    add(module: BiginFile["module"], recordId: string, name: string, bytes: Uint8Array | null, more: Partial<BiginFile> = {}) {
      const id = more.id ?? String(1000 + this.files.size);
      this.files.set(id, { id, name, size: bytes?.length ?? 5, madeAt: now, module, recordId, bytes, ...more });
      return id;
    },
  };
  const exportsAsked = new Map<string, { module: string; busy: number }>();
  const archiveFail = (what: string) => {
    archiveCalls.push(what);
    const f = archive.failures.shift();
    if (f) throw f;
  };
  const inPages = <T extends { id: string }>(all: T[], after: string | null) =>
    [...all].sort((a, b) => Number(a.id) - Number(b.id)).filter((x) => after === null || Number(x.id) > Number(after)).slice(0, archive.pageSize);
  const stream = (bytes: Uint8Array) => ({ body: new Response(bytes as BodyInit).body!, size: bytes.length });

  // The documents in Zoho Books, oldest page first. `booksCalls` records every page asked for.
  const booksCalls: { kind: BookKind; page: number }[] = [];
  const books = {
    ready: true,
    pageSize: 200,
    documents: [] as BookDocument[],
    failures: [] as LedgerError[],
    /** Somebody makes a document in Zoho Books. */
    add(kind: BookKind, number: string, more: Partial<BookDocument> = {}) {
      const doc: BookDocument = { id: `z${this.documents.length + 1}`, kind, number, date: "2026-10-20", status: "sent", reference: "", extra: [], biginJobId: kind === "Purchase order" ? undefined : null, ...more };
      this.documents.push(doc);
      return doc;
    },
  };

  // The AI service that reads messages: it gives the answers a test sets, in order, and records what it was asked.
  const questions: NoteQuestion[] = [];
  const reader = { answers: [] as unknown[] };

  const maybeFail = () => {
    const f = failures.shift();
    if (f) throw f;
  };

  let now = Date.parse("2026-11-02T08:00:00Z");
  const clock = {
    now: () => now,
    advanceMinutes: (m: number) => void (now += m * 60_000),
    advanceDays: (d: number) => void (now += d * 86_400_000),
  };

  const adapters: Adapters = {
    mailer: {
      ready: true,
      async send(email) {
        sentEmails.push(email);
      },
    },
    ledger: {
      async findContact({ phones, email }) {
        ledgerCalls.push({ op: "find" });
        maybeFail();
        for (const [id, c] of ledgerContacts) {
          if (c.phones.some((p) => phones.includes(p)) || (email && c.email === email)) return id;
        }
        return null;
      },
      async createContact(contact) {
        ledgerCalls.push({ op: "create", contact });
        maybeFail();
        const id = `zc_${ledgerContacts.size + 1}`;
        ledgerContacts.set(id, { ...contact, personId: `zp_${id}` });
        return { contactId: id, personId: `zp_${id}` };
      },
      async updateContact(ref, contact) {
        ledgerCalls.push({ op: "update", contactId: ref.contactId, contact });
        maybeFail();
        const existing = ledgerContacts.get(ref.contactId);
        if (!existing) throw new LedgerError("Zoho Books: Contact does not exist. (code 1002)", false);
        ledgerContacts.set(ref.contactId, { ...contact, personId: existing.personId });
        return { contactId: ref.contactId, personId: existing.personId };
      },
      async listItems() {
        ledgerCalls.push({ op: "listItems" });
        maybeFail();
        return ledger.items.map((i) => ({ ...i }));
      },
    },
    booksReader: {
      get ready() {
        return books.ready;
      },
      async page(kind, page) {
        booksCalls.push({ kind, page });
        const failure = books.failures.shift();
        if (failure) throw failure;
        const all = books.documents.filter((d) => d.kind === kind);
        return { documents: structuredClone(all.slice((page - 1) * books.pageSize, page * books.pageSize)), more: page * books.pageSize < all.length };
      },
    },
    crm: {
      ready: true,
      async deleted(module, page) {
        crmCalls.push({ deleted: module, page });
        crmMaybeFail();
        const to = page * bigin.pageSize;
        return { ids: crmDeleted[module].slice(to - bigin.pageSize, to), more: to < crmDeleted[module].length };
      },
      async page(module, { since, token }) {
        crmCalls.push({ module, since, token });
        crmMaybeFail();
        const time = (r: BiginRecord) => Date.parse(String(r.Modified_Time));
        const all = [...crmRecords[module].values()].filter((r) => since === null || time(r) >= since).sort((x, y) => time(y) - time(x) || x.id.localeCompare(y.id));
        const from = Number(token ?? 0);
        const to = from + bigin.pageSize;
        return {
          records: all.slice(from, to),
          next: to < all.length ? { token: String(to), expiresAt: bigin.tokenDays === null ? null : now + bigin.tokenDays * 86_400_000 } : null,
        };
      },
    },
    biginArchive: {
      get ready() {
        return archive.ready;
      },
      async count(module) {
        archiveFail(`count ${module}`);
        return archive.counts[module] ?? (module in crmRecords ? crmRecords[module as BiginModule].size : 0);
      },
      async startExport(module) {
        archiveFail(`export ${module}`);
        const id = String(500 + exportsAsked.size);
        exportsAsked.set(id, { module, busy: archive.busyFor });
        return id;
      },
      async exported(id) {
        archiveFail(`exported ${exportsAsked.get(id)!.module}`);
        const e = exportsAsked.get(id)!;
        return e.busy-- > 0 ? null : { count: e.module in crmRecords ? crmRecords[e.module as BiginModule].size : 0 };
      },
      async exportFile(id) {
        const { module } = exportsAsked.get(id)!;
        archiveFail(`export file ${module}`);
        return stream(new TextEncoder().encode(`PK list of ${module}`));
      },
      async notes(after) {
        archiveFail(`notes after ${after}`);
        return structuredClone(inPages(archive.notes, after));
      },
      async files(after) {
        archiveFail(`files after ${after}`);
        return inPages([...archive.files.values()], after).map(({ bytes: _, ...f }) => f);
      },
      async file({ id }) {
        archiveFail(`file ${id}`);
        const bytes = archive.files.get(id)?.bytes;
        return bytes ? stream(bytes) : { gone: "Bigin: the given URL seems to be wrong (INVALID_URL_PATTERN)" };
      },
    },
    jobReader: {
      ready: true,
      async read(question) {
        questions.push(question);
        const answer = reader.answers.shift();
        if (answer instanceof Error) throw answer;
        return answer;
      },
    },
    distance: {
      async roundTrip(base, address) {
        distanceLookups.push({ base, address });
        const f = distanceFailures.shift();
        if (f) throw f;
        return { ...(maps.legs.get(address) ?? maps.defaultLegs), method: "Fake maps (drive)" };
      },
    },
  };

  const deps: Deps = { ...adapters, clock, features: { ...FEATURES, ...features } };
  return Object.assign(deps, { clock, calls: { sentEmails, distanceLookups, ledger: ledgerCalls, crm: crmCalls, questions, books: booksCalls, archive: archiveCalls }, reader, books, archive, zoho: ledger, bigin, maps });
}
