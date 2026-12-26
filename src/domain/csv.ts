/** Opens in Excel as UTF-8 only with this in front. */
export const CSV_START = "\ufeff";
/** One line of a CSV file. Everything is kept as it is, so a text of several lines stays one. */
export const csvLine = (values: (string | number | null)[]) => `${values.map((v) => (v === null ? "" : /[",\r\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v))).join(",")}\r\n`;
