import "leaflet/dist/leaflet.css";
import { useEffect, useRef, useState } from "react";
import type { Map as LeafletMap, CircleMarker } from "leaflet";
import { api } from "./api";

interface Live {
  visitId: string;
  jobId: string;
  jobNumber: number;
  technician: { id: string; name: string };
  customerName: string;
  destination: { line: string; suburb: string };
  startedAt: number | null;
  position: { lat: number; lng: number; accuracyMeters: number | null; at: number } | null;
}

const STALE_AFTER_MS = 5 * 60_000;
const CAPE_TOWN: [number, number] = [-33.95, 18.5];

function ago(ms: number, now: number) {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  return m < 1 ? "just now" : m === 1 ? "1 min ago" : m < 60 ? `${m} min ago` : `${Math.floor(m / 60)} h ${m % 60} min ago`;
}

const directions = (l: Live) =>
  `https://www.google.com/maps/dir/?api=1&travelmode=driving${l.position ? `&origin=${l.position.lat},${l.position.lng}` : ""}&destination=${encodeURIComponent(
    [l.destination.line, l.destination.suburb].filter(Boolean).join(", "),
  )}`;

/** Technicians currently on the way, on a map, so the Office can tell the Customer when to expect them. */
export default function LiveView({ onOpenJob }: { onOpenJob: (jobId: string) => void }) {
  const [live, setLive] = useState<Live[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [now, setNow] = useState(Date.now());
  const mapEl = useRef<HTMLDivElement>(null);
  const map = useRef<LeafletMap | null>(null);
  const markers = useRef(new Map<string, CircleMarker>());
  const fitted = useRef("");
  const leaflet = useRef<typeof import("leaflet") | null>(null);

  // Poll every 20 seconds while this screen is open.
  useEffect(() => {
    let stop = false;
    const load = () =>
      api<Live[]>("GET", "/live")
        .then((l) => !stop && (setLive(l), setFailed(false), setNow(Date.now())))
        .catch(() => !stop && setFailed(true));
    load();
    const t = setInterval(load, 20_000);
    return () => {
      stop = true;
      clearInterval(t);
    };
  }, []);

  // Create the map once.
  useEffect(() => {
    let cancelled = false;
    import("leaflet").then((L) => {
      if (cancelled || !mapEl.current || map.current) return;
      leaflet.current = L;
      const m = L.map(mapEl.current).setView(CAPE_TOWN, 10);
      L.tileLayer("https://tile.openstreetmap.org/{z}/{x}/{y}.png", {
        maxZoom: 19,
        attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
      }).addTo(m);
      map.current = m;
      setNow(Date.now()); // re-run the marker effect now the map exists
    });
    return () => {
      cancelled = true;
      map.current?.remove();
      map.current = null;
      markers.current.clear();
    };
  }, []);

  // Keep the markers in step with the latest positions.
  useEffect(() => {
    const L = leaflet.current;
    const m = map.current;
    if (!L || !m || !live) return;
    const shown = live.filter((l) => l.position);
    const keep = new Set(shown.map((l) => l.visitId));
    for (const [id, marker] of markers.current) {
      if (!keep.has(id)) {
        marker.remove();
        markers.current.delete(id);
      }
    }
    for (const l of shown) {
      const pos = l.position!;
      const stale = Date.now() - pos.at > STALE_AFTER_MS;
      const style = { radius: 10, color: stale ? "#7a8782" : "#0f5c4d", fillColor: stale ? "#9aaba5" : "#1b8f77", fillOpacity: 0.9, weight: 3 };
      const existing = markers.current.get(l.visitId);
      if (existing) existing.setLatLng([pos.lat, pos.lng]).setStyle(style);
      else markers.current.set(l.visitId, L.circleMarker([pos.lat, pos.lng], style).bindTooltip(l.technician.name, { permanent: true, direction: "top", offset: [0, -8] }).addTo(m));
    }
    // Re-fit the view only when the set of Technicians on the map changes, so panning isn't undone every 20 seconds.
    const key = [...keep].sort().join(",");
    if (key && key !== fitted.current) {
      fitted.current = key;
      m.fitBounds(L.latLngBounds(shown.map((l) => [l.position!.lat, l.position!.lng] as [number, number])), { padding: [60, 60], maxZoom: 15 });
    }
    if (!key) fitted.current = "";
  }, [live, now]);

  return (
    <section className="stack">
      <div ref={mapEl} className="live-map" role="img" aria-label="Map of Technicians on the way" />
      {failed && <p className="error">Can't refresh. Check your connection.</p>}
      {live === null ? (
        <p className="muted">Loading…</p>
      ) : live.length === 0 ? (
        <p className="muted">Nobody is on the way right now.</p>
      ) : (
        <ul className="list">
          {live.map((l) => {
            const stale = l.position ? now - l.position.at > STALE_AFTER_MS : false;
            return (
              <li key={l.visitId}>
                <div>
                  <strong>{l.technician.name}</strong> → {l.customerName}
                  <div className="muted small">
                    Job {l.jobNumber} · {[l.destination.line, l.destination.suburb].filter(Boolean).join(", ")}
                  </div>
                  <div className={`small${stale ? " stale" : ""}`}>
                    {l.startedAt && <>Set off {ago(l.startedAt, now)} · </>}
                    {l.position ? `location ${ago(l.position.at, now)}${stale ? ": phone may be offline" : ""}` : "no location yet"}
                  </div>
                </div>
                <div className="row-actions">
                  <a className="button secondary" href={directions(l)} target="_blank" rel="noreferrer">Directions &amp; ETA</a>
                  <button className="secondary" onClick={() => onOpenJob(l.jobId)}>Job</button>
                </div>
              </li>
            );
          })}
        </ul>
      )}
      <p className="muted small">The map shows each Technician's last reported position while they are on the way, and clears it as soon as they arrive. Directions open in Google Maps from that position, with the travel time.</p>
    </section>
  );
}
