import { useEffect, useState, type ReactNode } from "react";
import { api, ApiError } from "./api";
import { rands } from "./ItemSearch";
import { dayLabel } from "./Schedule";

export interface Countdown {
  dueDate: string;
  daysLeft: number;
  level: "ok" | "soon" | "overdue";
}

export interface WarrantyState {
  jobId: string;
  jobNumber: number;
  status: string;
  customerName: string;
  partnerReference: string | null;
  sscClosedConfirmed: boolean;
  sparesReturned: boolean;
  exchange: boolean;
  unitReturned: boolean;
  extras: { amount: number; note: string | null };
  serialNumber: string | null;
  purchaseDate: string | null;
  interventionDate: string | null;
  countdowns: { exchangeUnit: Countdown | null; claimDeadline: Countdown | null };
  notClaimableBecause: string[];
}

interface Overview {
  counts: { readyToClaim: number; blocked: number; deadlinesThisWeek: number; overdue: number };
  checkBeforeAdding: WarrantyState[];
  deadlines: WarrantyState[];
}

const ERRORS: Record<string, string> = {
  invalid_extras_amount: "Enter the Extras as an amount in rand, e.g. 150 or 150.50.",
  extras_note_too_long: "Keep the Extras note under 500 characters.",
  invalid_purchase_date: "That purchase date isn't valid.",
  invalid_serial_number: "That serial number is too long.",
  serial_and_purchase_date_required: "This Job is ready to claim, so it needs its serial number and purchase date.",
  job_not_open: "This Job is closed or cancelled.",
};

const daysText = (d: number) => (d < 0 ? `${-d} ${d === -1 ? "day" : "days"} late` : d === 0 ? "due today" : `${d} ${d === 1 ? "day" : "days"} left`);

/** A coloured badge: grey while there's time, amber when it's close, red once passed. */
export function CountdownBadge({ label, c }: { label: string; c: Countdown }) {
  const cls = c.level === "overdue" ? "bad" : c.level === "soon" ? "warn" : "";
  return (
    <span className={`tag ${cls}`} title={`Due ${dayLabel(c.dueDate)}`}>
      {label}: {daysText(c.daysLeft)}
    </span>
  );
}

function Countdowns({ s }: { s: WarrantyState }) {
  return (
    <>
      {s.countdowns.exchangeUnit && <CountdownBadge label="Exchange unit back" c={s.countdowns.exchangeUnit} />}
      {s.countdowns.claimDeadline && <CountdownBadge label="Claim by" c={s.countdowns.claimDeadline} />}
    </>
  );
}

/** On a Warranty Job: what SMEG pays on, the countdowns, and why it can't be claimed yet. */
export function WarrantySection({ jobId, onChanged }: { jobId: string; onChanged: () => void }) {
  const [s, setS] = useState<WarrantyState | null>(null);
  const [extrasAmount, setExtrasAmount] = useState("");
  const [extrasNote, setExtrasNote] = useState("");
  const [serial, setSerial] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const show = (x: WarrantyState) => {
    setS(x);
    setExtrasAmount(x.extras.amount ? String(x.extras.amount) : "");
    setExtrasNote(x.extras.note ?? "");
    setSerial(x.serialNumber ?? "");
    setPurchaseDate(x.purchaseDate ?? "");
  };
  useEffect(() => {
    api<WarrantyState>("GET", `/jobs/${jobId}/warranty`).then(show);
  }, [jobId]);

  async function save(patch: Record<string, unknown>) {
    setBusy(true);
    setError(null);
    try {
      show(await api<WarrantyState>("PATCH", `/jobs/${jobId}/warranty`, patch));
      onChanged();
    } catch (err) {
      setError((err instanceof ApiError && ERRORS[err.code]) || "Couldn't save. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  if (!s) return null;
  const tick = (label: string, field: keyof WarrantyState, checked: boolean) => (
    <label className="checkbox">
      <input type="checkbox" checked={checked} disabled={busy} onChange={(e) => save({ [field]: e.target.checked })} />
      {label}
    </label>
  );
  const detailsChanged =
    (extrasAmount.trim() === "" ? 0 : Number(extrasAmount)) !== s.extras.amount ||
    extrasNote.trim() !== (s.extras.note ?? "") ||
    serial.trim().toUpperCase() !== (s.serialNumber ?? "") ||
    purchaseDate !== (s.purchaseDate ?? "");

  return (
    <div className="card stack">
      <h3>
        SMEG warranty <Countdowns s={s} />
      </h3>
      {s.interventionDate && <p className="muted small">Last Visit (intervention date): {dayLabel(s.interventionDate)}</p>}
      <div className="stack">
        {tick("SSC closed confirmed", "sscClosedConfirmed", s.sscClosedConfirmed)}
        {tick("Spares returned", "sparesReturned", s.sparesReturned)}
        {tick("Exchange or loan unit used", "exchange", s.exchange)}
        {s.exchange && tick("Unit returned", "unitReturned", s.unitReturned)}
      </div>
      <form
        className="stack"
        onSubmit={(e) => {
          e.preventDefault();
          const amount = extrasAmount.trim() === "" ? 0 : Number(extrasAmount.replace(",", "."));
          save({ extrasAmount: Number.isNaN(amount) ? -1 : amount, extrasNote, serialNumber: serial, purchaseDate: purchaseDate || null });
        }}
      >
        <div className="two-col">
          <label>
            Serial number
            <input value={serial} onChange={(e) => setSerial(e.target.value)} autoCapitalize="characters" />
          </label>
          <label>
            Purchase date
            <input type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
          </label>
        </div>
        <div className="two-col">
          <label>
            Extras (R, excl. VAT)
            <input inputMode="decimal" value={extrasAmount} placeholder="0" onChange={(e) => setExtrasAmount(e.target.value)} />
          </label>
          <label>
            Extras note
            <input value={extrasNote} placeholder="e.g. Toll gate, consumables" onChange={(e) => setExtrasNote(e.target.value)} />
          </label>
        </div>
        {detailsChanged && <button disabled={busy}>{busy ? "Saving…" : "Save"}</button>}
      </form>
      {error && <p className="error" role="alert">{error}</p>}
      {s.notClaimableBecause.length > 0 ? (
        <div className="warning small">
          <strong>Not claimable yet</strong>
          <ul>{s.notClaimableBecause.map((r) => <li key={r}>{r}</li>)}</ul>
        </div>
      ) : (
        <p className="small"><span className="tag good">Claimable</span> Ready for the next claim{s.extras.amount ? `, with ${rands(s.extras.amount)} Extras` : ""}.</p>
      )}
    </div>
  );
}

/** The Office's warranty page: counts, "Check before adding", and deadlines coming up. */
export function WarrantyOverview({ onOpenJob }: { onOpenJob: (jobId: string) => void }) {
  const [o, setO] = useState<Overview | null>(null);
  useEffect(() => {
    api<Overview>("GET", "/warranty").then(setO);
  }, []);
  if (!o) return <p className="muted">Loading…</p>;

  const row = (s: WarrantyState, extra?: ReactNode) => (
    <li key={s.jobId} className="clickable" onClick={() => onOpenJob(s.jobId)}>
      <div>
        <strong>Job {s.jobNumber}</strong> {s.customerName}
        <span className="muted"> · {s.partnerReference ? `Ticket ${s.partnerReference}` : "no ticket number"} · {s.status}</span>
        <div>
          <Countdowns s={s} />
        </div>
        {extra}
      </div>
    </li>
  );

  return (
    <section className="stack">
      <h2>SMEG warranty</h2>
      <div className="tiles">
        <div className="tile"><strong>{o.counts.readyToClaim}</strong><span>To submit to SMEG</span></div>
        <div className={`tile${o.counts.blocked ? " warn" : ""}`}><strong>{o.counts.blocked}</strong><span>Blocked</span></div>
        <div className={`tile${o.counts.deadlinesThisWeek ? " warn" : ""}`}><strong>{o.counts.deadlinesThisWeek}</strong><span>Deadlines this week</span></div>
        <div className={`tile${o.counts.overdue ? " bad" : ""}`}><strong>{o.counts.overdue}</strong><span>Overdue</span></div>
      </div>
      <h3>Check before adding</h3>
      {o.checkBeforeAdding.length === 0 ? (
        <p className="muted">Every Job ready to claim can go on the claim.</p>
      ) : (
        <ul className="list">
          {o.checkBeforeAdding.map((s) => row(s, <div className="small error">{s.notClaimableBecause.join(" · ")}</div>))}
        </ul>
      )}
      <h3>Deadlines coming up</h3>
      {o.deadlines.length === 0 ? <p className="muted">Nothing due in the next week.</p> : <ul className="list">{o.deadlines.map((s) => row(s))}</ul>}
    </section>
  );
}
