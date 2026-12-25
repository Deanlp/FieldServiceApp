import { describe, expect, it } from "vitest";
import { DistanceError } from "../../src/worker/adapters";
import { geoapifyDistance } from "../../src/worker/adapters/geoapify";

/**
 * The real Geoapify adapter against a scripted `fetch`: checks its requests match
 * docs/research/maps-distance-provider.md. Not a substitute for the check against the
 * live service (README, "Connect Geoapify").
 */

const BASE = { lat: -34.0, lon: 18.47, result_type: "building" };
const OAK = { lat: -34.04, lon: 18.45, result_type: "building" };
const routeOk = { features: [{ properties: { legs: [{ distance: 12_345 }, { distance: 12_789 }] } }] };

type Reply = { status?: number; body?: unknown } | Error;

function setup({ geocodes = [BASE, OAK] as unknown[], route = routeOk as Reply | object } = {}) {
  const seen: URL[] = [];
  let g = 0;
  const fetch = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    seen.push(url);
    let reply: Reply;
    if (url.pathname === "/v1/geocode/search") {
      const hit = geocodes[g++];
      reply = hit instanceof Error || (hit && typeof hit === "object" && "status" in hit) ? (hit as Reply) : { body: { results: hit ? [hit] : [] } };
    } else reply = route instanceof Error || "status" in route ? (route as Reply) : { body: route };
    if (reply instanceof Error) throw reply;
    return Response.json(reply.body ?? {}, { status: reply.status ?? 200 });
  }) as typeof globalThis.fetch;
  return { maps: geoapifyDistance({ apiKey: "key-123" }, { fetch }), seen };
}

const failure = (p: Promise<unknown>) => p.then(() => { throw new Error("expected a failure"); }, (e) => e as DistanceError);

describe("a round trip", () => {
  it("geocodes both addresses in South Africa, then routes base → address → base in one request", async () => {
    const { maps, seen } = setup();
    const trip = await maps.roundTrip("5 Beacon Hill, Lantern Bay", "14 Kettle Lane, Milkwood, South Africa");

    expect(trip).toEqual({ outboundKm: 12.345, returnKm: 12.789, method: "Geoapify drive (balanced); address matched to building" });
    expect(seen).toHaveLength(3);
    const [g1, g2, route] = seen;
    expect(g1!.origin).toBe("https://api.geoapify.com");
    expect(Object.fromEntries(g1!.searchParams)).toEqual({
      text: "5 Beacon Hill, Lantern Bay",
      filter: "countrycode:za",
      bias: "proximity:18.4241,-33.9249",
      limit: "1",
      format: "json",
      apiKey: "key-123",
    });
    expect(g2!.searchParams.get("text")).toBe("14 Kettle Lane, Milkwood, South Africa");
    expect(route!.pathname).toBe("/v1/routing");
    expect(Object.fromEntries(route!.searchParams)).toEqual({
      waypoints: "-34,18.47|-34.04,18.45|-34,18.47",
      mode: "drive",
      type: "balanced",
      apiKey: "key-123",
    });
  });

  it("accepts a match to the suburb, and says so in how it was worked out", async () => {
    const { maps } = setup({ geocodes: [BASE, { ...OAK, result_type: "suburb" }] });
    expect((await maps.roundTrip("base", "Milkwood")).method).toBe("Geoapify drive (balanced); address matched to suburb");
  });
});

describe("failures", () => {
  it("an address it can't find, or only finds as a province, is not retried", async () => {
    for (const hit of [undefined, { ...OAK, result_type: "state" }]) {
      const { maps } = setup({ geocodes: [BASE, hit] });
      const e = await failure(maps.roundTrip("base", "nowhere"));
      expect(e).toBeInstanceOf(DistanceError);
      expect(e.retryable).toBe(false);
      expect(e.message).toBe("The maps service couldn't find the service address. Check it, or enter the km by hand.");
    }
  });

  it("a rejected key is not retried, and the message never repeats the key or the address", async () => {
    const { maps } = setup({ geocodes: [{ status: 401, body: { statusCode: 401, error: "Unauthorized", message: "Invalid apiKey" } }] });
    const e = await failure(maps.roundTrip("5 Beacon Hill", "14 Kettle Lane"));
    expect(e.retryable).toBe(false);
    expect(e.message).toBe("Geoapify rejected the API key (Invalid apiKey). Check GEOAPIFY_API_KEY on the Worker.");
    expect(e.message).not.toContain("key-123");
    expect(e.message).not.toContain("Oak");
  });

  it("rate limits, outages and network errors are retried", async () => {
    for (const route of [{ status: 429, body: { message: "Too Many Requests" } }, { status: 503, body: {} }, new TypeError("network down")]) {
      const { maps } = setup({ route });
      const e = await failure(maps.roundTrip("base", "address"));
      expect(e).toBeInstanceOf(DistanceError);
      expect(e.retryable).toBe(true);
    }
  });

  it("no driving route is not retried", async () => {
    const { maps } = setup({ route: { features: [] } });
    const e = await failure(maps.roundTrip("base", "Robben Island"));
    expect(e.retryable).toBe(false);
    expect(e.message).toContain("no driving route");
  });
});
