import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError } from "./api";

/** Travel km on a Visit (ticket 11, #16), as the Office sees it. */
export interface VisitTravel {
  roundTripKm: number | null;
  outboundKm: number | null;
  returnKm: number | null;
  source: "calculated" | "office" | "technician" | null;
  setBy: string | null;
  setAt: number | null;
  method: string | null;
  error: string | null;
  pending: boolean;
}

export const km = (n: number) => `${n.toLocaleString("en-ZA", { minimumFractionDigits: 1, maximumFractionDigits: 1 })} km`;

/** A km figure as typed: "42,5" or "42.5". NaN if it isn't one. */
export const parseKmInput = (s: string) => (s.trim() ? Number(s.trim().replace(",", ".")) : Number.NaN);

function describe(t: VisitTravel) {
  if (t.roundTripKm === null) return null;
  if (t.source === "calculated") {
    const legs = t.outboundKm !== null && t.returnKm !== null ? ` (${km(t.outboundKm)} out, ${km(t.returnKm)} back)` : "";
    return `${km(t.roundTripKm)} round trip${legs}`;
  }
  return `${km(t.roundTripKm)} round trip, entered by ${t.setBy ?? (t.source === "office" ? "the Office" : "the Technician")}`;
}

/** The km line under a Visit, with Enter km / Edit km for the Office. */
export function TravelLine({ visitId, travel, onChanged }: { visitId: string; travel: VisitTravel; onChanged: () => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function send(roundTripKm: number | null) {
    setBusy(true);
    setError(null);
    try {
      await api("PATCH", `/visits/${visitId}/km`, { roundTripKm });
      setEditing(false);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError && err.code === "km_frozen" ? "This Job has been claimed, so its km can't be worked out again." : "Couldn't save the km. Try again.");
    } finally {
      setBusy(false);
    }
  }

  function save(e: FormEvent) {
    e.preventDefault();
    const n = parseKmInput(value);
    if (!Number.isFinite(n) || n < 0 || n > 2000) return setError("Enter the round trip in km, from 0 to 2 000.");
    void send(n);
  }

  if (editing) {
    return (
      <form className="row small" onSubmit={save}>
        <label>
          Round trip km{" "}
          <input inputMode="decimal" value={value} onChange={(e) => setValue(e.target.value)} autoFocus size={7} aria-label="Round trip km" />
        </label>
        <button disabled={busy}>Save</button>
        <button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button>
        {error && <span className="error" role="alert">{error}</span>}
      </form>
    );
  }

  const text = describe(travel);
  const startEdit = () => {
    setValue(travel.roundTripKm === null ? "" : String(travel.roundTripKm));
    setError(null);
    setEditing(true);
  };
  return (
    <div className="small travel">
      {text ? (
        <span>Travel: {text}</span>
      ) : travel.pending && !travel.error ? (
        <span className="muted">Travel: working out km…</span>
      ) : (
        <span>
          <span className="tag warn">km missing</span> {travel.error ?? ""}
          {travel.pending && <span className="muted"> Will try again.</span>}
        </span>
      )}{" "}
      <button className="link inline" onClick={startEdit}>{text ? "Edit km" : "Enter km"}</button>
      {travel.source && travel.source !== "calculated" && (
        <>
          {" · "}
          <button className="link inline" disabled={busy} onClick={() => send(null)}>Work it out again</button>
        </>
      )}
      {error && <span className="error" role="alert"> {error}</span>}
    </div>
  );
}

interface SettingsData {
  baseAddress: string | null;
  travel: { visitsMissingKm: number; lastError: string | null };
}

/** Settings (Office): the base address every trip starts and ends at. */
export function BaseAddress() {
  const [data, setData] = useState<SettingsData | null>(null);
  const [address, setAddress] = useState("");
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = () =>
    api<SettingsData>("GET", "/settings/base-address").then((d) => {
      setData(d);
      setAddress(d.baseAddress ?? "");
    });
  useEffect(() => {
    load();
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(false);
    try {
      const d = await api<SettingsData>("PUT", "/settings/base-address", { baseAddress: address });
      setData(d);
      setAddress(d.baseAddress ?? "");
      setSaved(true);
      // Km for Visits still missing it are worked out in the background; show the result shortly.
      setTimeout(load, 3000);
    } catch (err) {
      setError(err instanceof ApiError && err.code === "base_address_required" ? "Enter the base address." : "Couldn't save. Try again.");
    }
  }

  if (!data) return <p className="muted">Loading…</p>;
  return (
    <section className="stack">
      <form className="card stack" onSubmit={save}>
        <h3>Base address</h3>
        <p className="muted small">
          Every Visit's travel km is the driving round trip from here to the service address and back. Changing it only affects Visits that don't have km yet.
        </p>
        <label>
          Address
          <input value={address} onChange={(e) => { setAddress(e.target.value); setSaved(false); }} placeholder="Street, suburb, town" maxLength={300} />
        </label>
        <div className="row">
          <button>Save</button>
          {saved && <span className="muted small">Saved.</span>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
      </form>
      <div className="card stack">
        <h3>Travel km</h3>
        {data.travel.visitsMissingKm === 0 ? (
          <p className="muted">Every Visit has its km.</p>
        ) : (
          <p>
            <span className="tag warn">{data.travel.visitsMissingKm} {data.travel.visitsMissingKm === 1 ? "Visit" : "Visits"} missing km</span>{" "}
            {data.travel.lastError && <span className="small">Latest problem: {data.travel.lastError}</span>}
          </p>
        )}
      </div>
    </section>
  );
}
