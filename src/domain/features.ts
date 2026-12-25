/**
 * Parts of the app that are built but left out of the agreed first version (#32).
 * While a part is off, its screens don't show, its API routes answer 404 and its background
 * work doesn't run. Its tables and its code stay. To bring one back, set it to true here.
 */
export interface Features {
  /** The map of technicians on the way, and asking their phones for a location. */
  liveMap: boolean;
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
}

export const FEATURES: Features = {
  liveMap: false,
  warranty: false,
  travelKm: false,
  stats: false,
  itemSearch: false,
  contactPush: false,
  biginCopy: false,
};
