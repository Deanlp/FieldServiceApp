/**
 * Limits sign-in tries per network address: code requests and wrong codes together.
 * The Office and phones on one mobile network share an address, so this is set well
 * above normal use. The limits per person are in auth.ts.
 */
const HOUR = 3_600_000;
export const MAX_TRIES_PER_HOUR = 30;

/** An IPv4 address as it is; an IPv6 address cut to the /64 that one connection usually gets. */
export function networkOf(ip: string | undefined): string {
  if (!ip) return "unknown";
  if (!ip.includes(":")) return ip;
  const [head, tail] = ip.toLowerCase().split("::") as [string, string | undefined];
  const groups = head ? head.split(":") : [];
  if (tail !== undefined) {
    const end = tail ? tail.split(":") : [];
    while (groups.length + end.length < 8) groups.push("0");
    groups.push(...end);
  }
  return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

const hourOf = (now: number) => Math.floor(now / HOUR);

/** Counts one try and returns how many this network has made this hour. */
export async function countTry(db: D1Database, network: string, now: number): Promise<number> {
  const row = await db
    .prepare("INSERT INTO sign_in_try (network, hour, tries) VALUES (?, ?, 1) ON CONFLICT (network, hour) DO UPDATE SET tries = tries + 1 RETURNING tries")
    .bind(network, hourOf(now))
    .first<{ tries: number }>();
  return row!.tries;
}

export async function isLimited(db: D1Database, network: string, now: number): Promise<boolean> {
  const row = await db.prepare("SELECT tries FROM sign_in_try WHERE network = ? AND hour = ?").bind(network, hourOf(now)).first<{ tries: number }>();
  return (row?.tries ?? 0) >= MAX_TRIES_PER_HOUR;
}

/** Nightly: removes sign-in codes, sessions and counts that no longer do anything. */
export async function deleteOldSignIns(db: D1Database, now: number) {
  await db.batch([
    // Codes from the last hour still count towards the limit per person.
    db.prepare("DELETE FROM sign_in_code WHERE expires_at <= ?1 AND created_at <= ?1 - 3600000").bind(now),
    db.prepare("DELETE FROM user_session WHERE expires_at <= ?").bind(now),
    db.prepare("DELETE FROM sign_in_try WHERE hour < ?").bind(hourOf(now)),
  ]);
}
