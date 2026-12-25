import { useEffect, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { api, ApiError } from "./api";
import { dayLabel, todayInCapeTown } from "./Schedule";

interface ItemListStatus {
  count: number;
  refreshedAt: number | null;
  lastError: string | null;
}

interface PartOrder {
  id: string;
  jobId: string;
  supplier: string;
  supplierRef: string | null;
  partNumber: string;
  description: string;
  quantity: number;
  orderDate: string;
  expectedDate: string | null;
  arrivedAt: number | null;
}
interface Needed {
  id: string;
  partNumber: string;
  description: string;
  quantity: number;
}
interface PartLine {
  partNumber: string;
  description: string;
  quantity: number;
  visitPartId?: string;
}
interface JobParts {
  orders: PartOrder[];
  needed: Needed[];
  partsIn: boolean;
}
interface AwaitingRow {
  jobId: string;
  jobNumber: number;
  customerName: string;
  suburb: string;
  applianceType: string;
  ordered: boolean;
  partsIn: boolean;
  arrivedCount: number;
  earliestExpected: string | null;
  overdue: boolean;
  outstanding: { id: string; supplier: string; partNumber: string; description: string; quantity: number; expectedDate: string | null; overdue: boolean }[];
  needed: Needed[];
}

const ERRORS: Record<string, string> = {
  supplier_required: "Enter the supplier.",
  invalid_part: "Each part needs a part number, a description and a quantity of 1 or more.",
  invalid_date: "That date isn't valid.",
  invalid_expected_date: "The expected date can't be before the order date.",
  job_not_open: "This Job is closed or cancelled.",
};
const partText = (p: { quantity: number; partNumber: string; description: string }) => `${p.quantity} × ${p.partNumber} ${p.description}`;

/** Parts ordered for one Job, with ordering, arrival and the "parts in" banner. */
export function JobPartsSection({ jobId, status, canMoveToAwaitingParts, onChanged }: { jobId: string; status: string; canMoveToAwaitingParts: boolean; onChanged: () => void }) {
  const [data, setData] = useState<JobParts | null>(null);
  const [ordering, setOrdering] = useState(false);
  const load = () => api<JobParts>("GET", `/jobs/${jobId}/parts-orders`).then(setData);
  useEffect(() => {
    load();
  }, [jobId]);
  if (!data) return null;

  const today = todayInCapeTown();
  const open = status !== "Closed" && status !== "Cancelled";

  async function patch(id: string, body: object) {
    await api("PATCH", `/parts-orders/${id}`, body);
    await load();
    onChanged();
  }

  return (
    <section className="stack">
      <h3>Parts</h3>
      {data.partsIn && status === "Awaiting parts" && <div className="banner">✔ All parts are in. Book the return Visit.</div>}
      {data.orders.length === 0 && data.needed.length === 0 && <p className="muted">Nothing ordered.</p>}
      {data.needed.length > 0 && (
        <div className="warning">
          <strong>Technician says these are still needed</strong>
          {data.needed.map((n) => <p key={n.id}>{partText(n)}</p>)}
        </div>
      )}
      <ul className="list">
        {data.orders.map((o) => {
          const overdue = o.arrivedAt === null && o.expectedDate !== null && o.expectedDate < today;
          return (
            <li key={o.id} className={overdue ? "overdue" : o.arrivedAt ? "done" : ""}>
              <div>
                <strong>{partText(o)}</strong>
                <div className="muted small">
                  {o.supplier}{o.supplierRef ? ` · ${o.supplierRef}` : ""} ·{" "}
                  {o.arrivedAt
                    ? `arrived ${new Date(o.arrivedAt).toLocaleDateString("en-ZA", { day: "numeric", month: "short", timeZone: "Africa/Johannesburg" })}`
                    : o.expectedDate
                      ? `${overdue ? "overdue, was due" : "expected"} ${dayLabel(o.expectedDate)}`
                      : "no arrival date yet"}
                </div>
              </div>
              <div className="row-actions">
                {o.arrivedAt ? (
                  <button className="secondary" onClick={() => patch(o.id, { arrived: false })}>Not arrived</button>
                ) : (
                  <>
                    <button onClick={() => patch(o.id, { arrived: true })}>Arrived</button>
                    <button
                      className="secondary"
                      onClick={() => {
                        const d = prompt("New expected date (YYYY-MM-DD)", o.expectedDate ?? "");
                        if (d) patch(o.id, { expectedDate: d }).catch(() => alert("That date isn't valid, or is before the order date."));
                      }}
                    >
                      Date
                    </button>
                  </>
                )}
                <button
                  className="secondary danger"
                  aria-label="Remove line"
                  onClick={() => confirm(`Remove ${partText(o)}?`) && api("DELETE", `/parts-orders/${o.id}`).then(load).then(onChanged)}
                >
                  ×
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      {open &&
        (ordering ? (
          <OrderForm
            jobId={jobId}
            needed={data.needed}
            offerMove={canMoveToAwaitingParts && status !== "Awaiting parts"}
            onCancel={() => setOrdering(false)}
            onOrdered={async () => {
              setOrdering(false);
              await load();
              onChanged();
            }}
          />
        ) : (
          <button className={data.orders.length ? "secondary" : ""} onClick={() => setOrdering(true)}>Order parts</button>
        ))}
    </section>
  );
}

function OrderForm({ jobId, needed, offerMove, onCancel, onOrdered }: { jobId: string; needed: Needed[]; offerMove: boolean; onCancel: () => void; onOrdered: () => void }) {
  const [supplier, setSupplier] = useState("");
  const [supplierRef, setSupplierRef] = useState("");
  const [orderDate, setOrderDate] = useState(todayInCapeTown());
  const [expectedDate, setExpectedDate] = useState("");
  const [parts, setParts] = useState<PartLine[]>(
    needed.length ? needed.map((n) => ({ partNumber: n.partNumber, description: n.description, quantity: n.quantity, visitPartId: n.id })) : [{ partNumber: "", description: "", quantity: 1 }],
  );
  const [move, setMove] = useState(offerMove);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("POST", `/jobs/${jobId}/parts-orders`, {
        supplier,
        supplierRef,
        orderDate,
        expectedDate: expectedDate || null,
        parts: parts.filter((p) => p.partNumber || p.description),
        moveToAwaitingParts: move,
      });
      onOrdered();
    } catch (err) {
      setError((err instanceof ApiError && ERRORS[err.code]) || "Couldn't save the order. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }
  const set = (i: number, patch: Partial<PartLine>) => setParts(parts.map((p, j) => (j === i ? { ...p, ...patch } : p)));

  return (
    <form onSubmit={submit} className="card stack">
      <h3>Order parts</h3>
      <div className="row">
        <label>
          Supplier
          <input required value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="e.g. SMEG SA" />
        </label>
        <label>
          Supplier order ref
          <input value={supplierRef} onChange={(e) => setSupplierRef(e.target.value)} />
        </label>
      </div>
      <div className="row">
        <label>
          Ordered
          <input type="date" required value={orderDate} onChange={(e) => setOrderDate(e.target.value)} />
        </label>
        <label>
          Expected
          <input type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} />
        </label>
      </div>
      <fieldset className="stack">
        <legend>Parts</legend>
        {parts.map((p, i) => (
          <div key={i} className="part-row">
            <input aria-label="Part number" placeholder="Part no." value={p.partNumber} onChange={(e) => set(i, { partNumber: e.target.value })} />
            <input aria-label="Description" placeholder="Description" value={p.description} onChange={(e) => set(i, { description: e.target.value })} />
            <input aria-label="Quantity" type="number" min={1} value={p.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} />
            <button type="button" className="secondary" aria-label="Remove part" onClick={() => setParts(parts.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        <button type="button" className="link" onClick={() => setParts([...parts, { partNumber: "", description: "", quantity: 1 }])}>+ Add a part</button>
      </fieldset>
      {offerMove && (
        <label className="checkbox">
          <input type="checkbox" checked={move} onChange={(e) => setMove(e.target.checked)} />
          Move this Job to Awaiting parts
        </label>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save order"}</button>
      </div>
    </form>
  );
}

/** The copy of the Zoho Books item list that parts are picked from, with a refresh button. */
function ItemListPanel() {
  const [status, setStatus] = useState<ItemListStatus | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    api<ItemListStatus>("GET", "/items/status").then(setStatus).catch(() => {});
  }, []);
  async function refresh() {
    setBusy(true);
    try {
      setStatus(await api<ItemListStatus>("POST", "/items/refresh"));
    } catch {
      setStatus((s) => (s ? { ...s, lastError: "Couldn't reach the app. Check your connection and try again." } : s));
    } finally {
      setBusy(false);
    }
  }
  if (!status) return null;
  const at = status.refreshedAt
    ? new Date(status.refreshedAt).toLocaleString("en-ZA", { timeZone: "Africa/Johannesburg", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })
    : null;
  return (
    <div className="card small stack">
      <div>
        <strong>Zoho Books parts list:</strong> {status.count} items{at ? `, updated ${at}` : ", never loaded"}. It updates every night.
      </div>
      {status.lastError && <p className="error" role="alert">Last update failed: {status.lastError}</p>}
      <button className="secondary" disabled={busy} onClick={refresh}>{busy ? "Updating…" : "Update now"}</button>
    </div>
  );
}

/** Every Job waiting on parts, most urgent first. */
export function AwaitingParts({ onOpenJob }: { onOpenJob: (jobId: string) => void }) {
  const [rows, setRows] = useState<AwaitingRow[] | null>(null);
  useEffect(() => {
    api<AwaitingRow[]>("GET", "/parts/awaiting").then(setRows);
  }, []);
  if (!rows) return <p className="muted">Loading…</p>;
  if (rows.length === 0)
    return (
      <section className="stack">
        <p className="muted">No Jobs are waiting on parts.</p>
        {FEATURES.itemSearch && <ItemListPanel />}
      </section>
    );
  return (
    <section className="stack">
      {FEATURES.itemSearch && <ItemListPanel />}
      <ul className="list">
        {rows.map((r) => (
          <li key={r.jobId} className={`clickable${r.overdue ? " overdue" : ""}${r.partsIn ? " ready" : ""}`} onClick={() => onOpenJob(r.jobId)}>
            <div>
              <strong>Job {r.jobNumber}</strong> {r.customerName}
              {r.partsIn && <span className="tag good">Parts in: book return Visit</span>}
              {r.overdue && <span className="tag bad">Overdue</span>}
              {!r.ordered && <span className="tag warn">Not ordered yet</span>}
              <div className="muted small">{r.suburb} · {r.applianceType}</div>
              {r.outstanding.map((o) => (
                <div key={o.id} className="small">
                  {partText(o)} <span className="muted">· {o.supplier} · {o.expectedDate ? (o.overdue ? `was due ${dayLabel(o.expectedDate)}` : `due ${dayLabel(o.expectedDate)}`) : "no date"}</span>
                </div>
              ))}
              {r.needed.map((n) => (
                <div key={n.id} className="small muted">Needed: {partText(n)}</div>
              ))}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}
