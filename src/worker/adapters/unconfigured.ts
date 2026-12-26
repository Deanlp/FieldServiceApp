import { CrmError, DistanceError, LedgerError, ReaderError, type Adapters, type Crm, type Ledger } from "./index";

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

const crmNotConnected = async () => {
  throw new CrmError("Bigin is not connected yet. See the README section on connecting Bigin.", false);
};
const unconnectedCrm: Crm = { ready: false, page: crmNotConnected, deleted: crmNotConnected };

/** Production adapters until each real integration ticket lands. */
export function unconfiguredAdapters(): Adapters {
  return {
    mailer: { ready: false, send: notConfigured("Mailer") },
    ledger: unconnectedLedger,
    booksReader: { ready: false, page: async () => ledgerNotConnected() },
    crm: unconnectedCrm,
    jobReader: {
      ready: false,
      read: async () => {
        throw new ReaderError("No AI service is connected yet.", false);
      },
    },
    distance: {
      roundTrip: () => {
        throw new DistanceError("Travel km can't be worked out yet: the maps service isn't connected. See the README section on connecting Geoapify.", false);
      },
    },
  };
}
