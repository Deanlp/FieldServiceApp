import { LedgerError, type Adapters, type Ledger } from "./index";

const notConfigured = (name: string) => () => {
  throw new Error(`${name} adapter is not configured yet`);
};

const ledgerNotConnected = () => {
  throw new LedgerError("Zoho Books is not connected yet. See the README section on connecting Zoho Books.", false);
};
const unconnectedLedger: Ledger = {
  findContact: ledgerNotConnected,
  createContact: ledgerNotConnected,
  updateContact: ledgerNotConnected,
  listItems: ledgerNotConnected,
};

/** Production adapters until each real integration ticket lands. */
export function unconfiguredAdapters(): Adapters {
  return {
    mailer: { send: notConfigured("Mailer") },
    ledger: unconnectedLedger,
    crm: {},
    distance: { roundTripKm: notConfigured("Distance") },
  };
}
