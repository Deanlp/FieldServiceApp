import { DistanceError, type Distance, type RoundTrip } from "./index";
import { sendJson } from "./zoho-oauth";

/**
 * The real Distance adapter: Geoapify geocoding and routing (docs/research/maps-distance-provider.md).
 * Geoapify's terms let us store both the km and the coordinates, which the Warranty Claim needs.
 * One routing request with three waypoints (base | address | base) gives the two directed legs.
 */
export const GEOAPIFY_URL = "https://api.geoapify.com";
/** Cape Town city centre (lon,lat), to favour local matches for ambiguous street names. */
const CAPE_TOWN = "18.4241,-33.9249";
/** Matches this vague are too far off to claim travel on (a whole province, say). */
const TOO_VAGUE = new Set(["country", "state", "county", "unknown"]);
const ROUTE_TYPE = "balanced";

export interface GeoapifyConfig {
  apiKey: string;
  baseUrl?: string;
}

type Point = { lat: number; lon: number; matched: string };

export function geoapifyDistance(config: GeoapifyConfig, opts: { fetch?: typeof fetch } = {}): Distance {
  const doFetch = opts.fetch ?? ((input, init) => fetch(input, init));
  const base = (config.baseUrl ?? GEOAPIFY_URL).replace(/\/+$/, "");
  const fail = (message: string, retryable: boolean) => new DistanceError(message, retryable);

  async function get(path: string, params: Record<string, string>) {
    const url = `${base}${path}?${new URLSearchParams({ ...params, apiKey: config.apiKey })}`;
    const { status, body } = await sendJson(doFetch, url, { method: "GET", headers: { accept: "application/json" } }, fail, "Geoapify");
    if (status === 200) return body;
    // Never echo the URL: it holds the key and a Customer's address.
    const reason = typeof body.message === "string" ? body.message : `HTTP ${status}`;
    if (status === 401 || status === 403) throw fail(`Geoapify rejected the API key (${reason}). Check GEOAPIFY_API_KEY on the Worker.`, false);
    throw fail(`Geoapify: ${reason}`, status === 429 || status >= 500);
  }

  async function geocode(address: string, what: string): Promise<Point> {
    const body = await get("/v1/geocode/search", { text: address, filter: "countrycode:za", bias: `proximity:${CAPE_TOWN}`, limit: "1", format: "json" });
    const hit = (body.results as Record<string, unknown>[] | undefined)?.[0];
    const lat = hit?.lat;
    const lon = hit?.lon;
    const type = typeof hit?.result_type === "string" ? hit.result_type : "unknown";
    if (typeof lat !== "number" || typeof lon !== "number" || TOO_VAGUE.has(type)) {
      throw fail(`The maps service couldn't find the ${what}. Check it, or enter the km by hand.`, false);
    }
    return { lat, lon, matched: type };
  }

  return {
    async roundTrip(baseAddress, address): Promise<RoundTrip> {
      const from = await geocode(baseAddress, "base address");
      const to = await geocode(address, "service address");
      const waypoint = (p: Point) => `${p.lat},${p.lon}`;
      const body = await get("/v1/routing", { waypoints: [from, to, from].map(waypoint).join("|"), mode: "drive", type: ROUTE_TYPE });
      const legs = ((body.features as Record<string, any>[] | undefined)?.[0]?.properties?.legs ?? []) as { distance?: unknown }[];
      const [out, back] = legs.map((l) => l.distance);
      if (legs.length !== 2 || typeof out !== "number" || typeof back !== "number") {
        throw fail("The maps service found no driving route to the service address. Enter the km by hand.", false);
      }
      return {
        outboundKm: out / 1000,
        returnKm: back / 1000,
        method: `Geoapify drive (${ROUTE_TYPE}); address matched to ${to.matched}`,
      };
    },
  };
}
