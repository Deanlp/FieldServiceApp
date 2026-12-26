/** A Job's number as people write and say it: "AR9010". It is also the Job's address in the app, /jobs/AR9010. */
export const jobRef = (number: number) => `AR${number}`;

/**
 * Where the numbers of the Jobs made here start, until the switch from Bigin (#58). Bigin still gives out its own, and the two may never
 * meet (ADR 0016).
 */
export const FIRST_OWN_NUMBER = 90001;

/** 9010 from "AR9010" or "ar9010", or null when it isn't a Job number. */
export function parseJobRef(text: string): number | null {
  const digits = /^AR(\d{1,9})$/i.exec(text)?.[1];
  return digits === undefined ? null : Number(digits);
}
