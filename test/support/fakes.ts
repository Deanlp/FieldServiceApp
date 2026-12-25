import { CrmError, DistanceError, LedgerError, type Adapters, type CrmContact, type LedgerContact, type LedgerItem, type OutgoingEmail } from "../../src/worker/adapters";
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

  // Bigin: an in-memory CRM, the same way. Records are keyed by id; `module` says where each lives.
  type CrmCall = { op: "find" | "create" | "update"; recordId?: string; contact?: CrmContact };
  const crmCalls: CrmCall[] = [];
  const crmRecords = new Map<string, CrmContact & { module: "Contacts" | "Accounts" }>();
  const crmFailures: CrmError[] = [];
  const moduleOf = (kind: CrmContact["kind"]) => (kind === "person" ? "Contacts" : "Accounts");
  let nextCrmId = 1;
  const bigin = {
    records: crmRecords,
    failNext(count = 1, { retryable = true, message = "Bigin: Internal server error (INTERNAL_ERROR)" } = {}) {
      crmFailures.push(...Array.from({ length: count }, () => new CrmError(message, retryable)));
    },
    /** Puts a record straight into Bigin, as if someone had created it there. */
    seed(contact: CrmContact) {
      const id = `b${nextCrmId++}`;
      crmRecords.set(id, { ...contact, module: moduleOf(contact.kind) });
      return id;
    },
  };
  const crmMaybeFail = () => {
    const f = crmFailures.shift();
    if (f) throw f;
  };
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
    crm: {
      async findContact(kind, { phones, email }) {
        crmCalls.push({ op: "find" });
        crmMaybeFail();
        for (const [id, r] of crmRecords) {
          if (r.module !== moduleOf(kind)) continue;
          if (r.phones.some((p) => phones.includes(p)) || (email && r.email === email)) return id;
        }
        return null;
      },
      async createContact(contact) {
        crmCalls.push({ op: "create", contact });
        crmMaybeFail();
        // Upsert on the app's id, like the real adapter.
        for (const [id, r] of crmRecords) {
          if (r.appId === contact.appId && r.module === moduleOf(contact.kind)) {
            crmRecords.set(id, { ...contact, module: r.module });
            return id;
          }
        }
        return bigin.seed(contact);
      },
      async updateContact(recordId, contact) {
        crmCalls.push({ op: "update", recordId, contact });
        crmMaybeFail();
        if (!crmRecords.has(recordId)) return bigin.seed(contact); // deleted in Bigin: created again
        crmRecords.set(recordId, { ...contact, module: moduleOf(contact.kind) });
        return recordId;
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
  return Object.assign(deps, { clock, calls: { sentEmails, distanceLookups, ledger: ledgerCalls, crm: crmCalls }, zoho: ledger, bigin, maps });
}
