/**
 * A serial number as it is matched: "SN 123-45" and "sn12345" are both "SN12345". The column `job.serial_key` does the same
 * to every saved one (migration 0033), so a sign that is added here has to be added there too.
 * Null when it can't be one, such as "N/A", "unknown", "00000" or "1234": those are on many appliances and say nothing.
 */
export function serialKey(typed: string | null | undefined): string | null {
  const key = (typed ?? "").replace(/[ \-./_:#\t\n\u00a0\u2013\u2014]/g, "").toUpperCase();
  const own = key.replace(/^SN/, "");
  const means = own.length >= 5 && /\d/.test(own) && !/^(.)\1*$/.test(own);
  return means ? key : null;
}
