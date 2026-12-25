import { CrmError, DistanceError, LedgerError, type Adapters, type Crm, type Ledger } from "./index";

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

const crmNotConnected = () => {
  throw new CrmError("Bigin is not connected yet. See the README section on connecting Bigin.", false);
};
const unconnectedCrm: Crm = { findContact: crmNotConnected, createContact: crmNotConnected, updateContact: crmNotConnected };

/** Production adapters until each real integration ticket lands. */
export function unconfiguredAdapters(): Adapters {
  return {
    mailer: { ready: false, send: notConfigured("Mailer") },
    ledger: unconnectedLedger,
    crm: unconnectedCrm,
    distance: {
      roundTrip: () => {
        throw new DistanceError("Travel km can't be worked out yet: the maps service isn't connected. See the README section on connecting Geoapify.", false);
      },
    },
  };
}
