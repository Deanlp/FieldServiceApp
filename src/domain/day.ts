/** Dates as people read them. Written out here, because phones and servers don't all word a date the same way. */

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** "12 January", with the year when it isn't this year's. `iso` and `today` are like "2027-01-12". */
export function dateInWords(iso: string, today: string): string {
  const d = new Date(`${iso}T00:00:00Z`);
  return `${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}${iso.slice(0, 4) === today.slice(0, 4) ? "" : ` ${d.getUTCFullYear()}`}`;
}

/** "Tuesday 12 January", with the year when it isn't this year's. */
export const dayInWords = (iso: string, today: string) => `${DAYS[new Date(`${iso}T00:00:00Z`).getUTCDay()]} ${dateInWords(iso, today)}`;
