/**
 * Parts of the app that are built but left out of the agreed first version (#32).
 * While a part is off, its screens don't show, its API routes answer 404 and its background
 * work doesn't run. Its tables and its code stay. To bring one back, set it to true here.
 */
export interface Features {
  /** The Warranty screen, the warranty section on a Job, and the details SMEG's portal needs. */
  warranty: boolean;
  /** Travel km per Visit, and the base address in Settings. Uses Geoapify. */
  travelKm: boolean;
  /** The Stats screen and its downloads. */
  stats: boolean;
  /** Searching the Zoho Books item list for parts, and copying that list every night. */
  itemSearch: boolean;
  /** Sending new and changed Contacts to Zoho Books. */
  contactPush: boolean;
  /** Copying contacts and companies from Bigin until the switch (ADR 0015). Stays off until the privacy check (#44) is done and the owner says so. */
  biginCopy: boolean;
  /** Bringing the photos in Bigin across, and saving a full backup of it (ADR 0029). Stays off until the owner says so. */
  biginBackup: boolean;
  /** The screens for the day that the business switches from Bigin to the app (ADR 0030). Stays off until the owner says so. */
  biginSwitch: boolean;
  /** Reading the numbers of quotes, invoices and purchase orders from Zoho Books (ADR 0028). Stays off until the owner says so. */
  booksLinks: boolean;
  /** Filling in a new Job from a pasted message (ADR 0023). Stays off until the owner has chosen the AI service that reads it. */
  jobReader: boolean;
  /** Deleting old photos, jobs and contacts after the owner approved the list, and everything about one person (ADR 0031). Stays off until the owner has said how long to keep records. */
  oldRecords: boolean;
}

export const FEATURES: Features = {
  warranty: false,
  travelKm: false,
  stats: false,
  itemSearch: false,
  contactPush: false,
  biginCopy: false,
  biginBackup: false,
  biginSwitch: false,
  booksLinks: false,
  jobReader: false,
  oldRecords: false,
};
