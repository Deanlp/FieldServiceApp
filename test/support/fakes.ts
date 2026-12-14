import { LedgerError, type Adapters, type LedgerContact, type LedgerItem, type OutgoingEmail } from "../../src/worker/adapters";
import type { Deps } from "../../src/worker/app";

/**
 * Recording fakes for every outside system. Tests inspect `.calls` to see what
 * the app tried to send, without anything leaving the machine.
 */
export function fakeAdapters(options: { roundTripKm?: number } = {}) {
  const sentEmails: OutgoingEmail[] = [];
  const distanceLookups: { from: string; to: string }[] = [];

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
    crm: {},
    distance: {
      async roundTripKm(from, to) {
        distanceLookups.push({ from, to });
        return options.roundTripKm ?? 20;
      },
    },
  };

  const deps: Deps = { ...adapters, clock };
  return Object.assign(deps, { clock, calls: { sentEmails, distanceLookups, ledger: ledgerCalls }, zoho: ledger });
}
