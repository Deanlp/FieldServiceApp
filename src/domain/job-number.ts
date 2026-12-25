/** A Job's number as people write and say it: "AR9010". It is also the Job's address in the app, /jobs/AR9010. */
export const jobRef = (number: number) => `AR${number}`;

/** 9010 from "AR9010" or "ar9010", or null when it isn't a Job number. */
export function parseJobRef(text: string): number | null {
  const digits = /^AR(\d{1,9})$/i.exec(text)?.[1];
  return digits === undefined ? null : Number(digits);
}
