import { useEffect, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { isOpen } from "../domain/job-lifecycle";
import { jobRef } from "../domain/job-number";
import { partText } from "../domain/part-text";
import { api } from "./api";
import { Link } from "./router";
import { dayLabel, todayInCapeTown } from "./Schedule";
import { ErrorText, explain, Page, Pill, say, useLoad } from "./ui";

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
  /** The technician said so in a report. */
  wrong?: true;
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
interface WaitingRow {
  jobId: string;
  jobNumber: number;
  customerName: string;
  suburb: string;
  applianceType: string;
  ordered: boolean;
  /** Bigin says only that there are parts, not which. */
  fromBigin: boolean;
  partsIn: boolean;
  arrivedCount: number;
  earliestExpected: string | null;
  overdue: boolean;
  outstanding: { id: string; supplier: string; partNumber: string; description: string; quantity: number; expectedDate: string | null; overdue: boolean }[];
  needed: Needed[];
}

const ERRORS: Record<string, string> = {
  supplier_required: "Enter the supplier.",
  invalid_part: "Each part needs a description and a quantity of 1 or more.",
  invalid_date: "That date isn't valid.",
  invalid_expected_date: "The expected date can't be before the order date.",
  job_not_open: "This job is closed.",
};

/** Parts ordered for one Job, with ordering, arrival and the "parts in" banner. */
export function JobPartsSection({ jobId, status, fromBigin, bigin, onChanged }: { jobId: string; status: string; fromBigin: boolean; bigin: string | null; onChanged: () => void }) {
  const { data, reload: load, waiting } = useLoad<JobParts>(`/jobs/${jobId}/parts-orders`, "Couldn't load the parts.");
  const [ordering, setOrdering] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!data) return <section id="parts" tabIndex={-1}><h2>Parts</h2>{waiting}</section>;

  const today = todayInCapeTown();
  const open = isOpen(status) && !fromBigin;

  async function change(method: "PATCH" | "DELETE", id: string, body: object | undefined, saved: string) {
    setError(null);
    try {
      await api(method, `/parts-orders/${id}`, body);
      await load();
      onChanged();
      say(saved);
    } catch (err) {
      setError(explain(err, "Couldn't save that.", { invalid_date: "That date isn't valid.", invalid_expected_date: ERRORS.invalid_expected_date! }));
    }
  }

  return (
    <section id="parts" tabIndex={-1}>
      <h2>Parts</h2>
      {data.partsIn && data.needed.length === 0 && status === "To book" && <p className="note good">All parts are here. Book the return visit.</p>}
      {data.orders.length === 0 && data.needed.length === 0 && !bigin && <p className="muted">No parts on this job.</p>}
      {bigin && <p><strong>Parts from Bigin</strong> <Pill tone={bigin === "Needed" ? "warn" : undefined}>{bigin}</Pill></p>}
      {data.needed.length > 0 && (
        <div className="note">
          <strong>The technician still needs</strong>
          {data.needed.map((n) => <p key={n.id}>{partText(n)}</p>)}
        </div>
      )}
      <ul className="list">
        {data.orders.map((o) => {
          const overdue = o.arrivedAt === null && o.expectedDate !== null && o.expectedDate < today;
          return (
            <li key={o.id} className={overdue ? "overdue" : o.arrivedAt ? "done" : ""}>
              <div>
                <strong>{partText(o)}</strong> {o.wrong && <Pill tone="bad">Wrong part</Pill>}
                <div className="muted small">
                  {o.supplier}{o.supplierRef ? ` ${o.supplierRef}` : ""},{" "}
                  {o.arrivedAt
                    ? `arrived ${new Date(o.arrivedAt).toLocaleDateString("en-ZA", { day: "numeric", month: "short", timeZone: "Africa/Johannesburg" })}`
                    : o.expectedDate
                      ? `${overdue ? "overdue, was due" : "expected"} ${dayLabel(o.expectedDate)}`
                      : "no arrival date yet"}
                </div>
              </div>
              <div className="row-actions">
                {o.wrong ? null : o.arrivedAt ? (
                  <button className="secondary" onClick={() => change("PATCH", o.id, { arrived: false }, "Marked as not arrived")}>Not arrived</button>
                ) : (
                  <>
                    <button onClick={() => change("PATCH", o.id, { arrived: true }, "Marked as arrived")}>Arrived</button>
                    <button
                      className="secondary"
                      onClick={() => {
                        const d = prompt("New expected date (YYYY-MM-DD)", o.expectedDate ?? "");
                        if (d) void change("PATCH", o.id, { expectedDate: d }, "The date is saved");
                      }}
                    >
                      Date
                    </button>
                  </>
                )}
                <button
                  className="secondary danger"
                  aria-label={`Remove ${partText(o)}`}
                  onClick={() => { if (confirm(`Remove ${partText(o)}?`)) void change("DELETE", o.id, undefined, "The part is removed"); }}
                >
                  ×
                </button>
              </div>
            </li>
          );
        })}
      </ul>
      <ErrorText>{error}</ErrorText>
      {open &&
        (ordering ? (
          <OrderForm
            jobId={jobId}
            needed={data.needed}
            onCancel={() => setOrdering(false)}
            onOrdered={async () => {
              setOrdering(false);
              await load();
              onChanged();
            }}
          />
        ) : (
          <button className="secondary" onClick={() => setOrdering(true)}>Order parts</button>
        ))}
    </section>
  );
}

function OrderForm({ jobId, needed, onCancel, onOrdered }: { jobId: string; needed: Needed[]; onCancel: () => void; onOrdered: () => void }) {
  const [supplier, setSupplier] = useState("");
  const [supplierRef, setSupplierRef] = useState("");
  const [orderDate, setOrderDate] = useState(todayInCapeTown());
  const [expectedDate, setExpectedDate] = useState("");
  const [parts, setParts] = useState<PartLine[]>(
    needed.length ? needed.map((n) => ({ partNumber: n.partNumber, description: n.description, quantity: n.quantity, visitPartId: n.id })) : [{ partNumber: "", description: "", quantity: 1 }],
  );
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
      });
      say("The order is saved");
      onOrdered();
    } catch (err) {
      setError(explain(err, "Couldn't save the order.", ERRORS));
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
          <input required value={supplier} onChange={(e) => setSupplier(e.target.value)} placeholder="Who you order from" />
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
            <input aria-label="Part number" placeholder="Part number" value={p.partNumber} onChange={(e) => set(i, { partNumber: e.target.value })} />
            <input aria-label="Description" placeholder="Description" value={p.description} onChange={(e) => set(i, { description: e.target.value })} />
            <input aria-label="Quantity" type="number" min={1} value={p.quantity} onChange={(e) => set(i, { quantity: Number(e.target.value) })} />
            <button type="button" className="secondary" aria-label="Remove part" onClick={() => setParts(parts.filter((_, j) => j !== i))}>×</button>
          </div>
        ))}
        <button type="button" className="link" onClick={() => setParts([...parts, { partNumber: "", description: "", quantity: 1 }])}>+ Add a part</button>
      </fieldset>
      <ErrorText>{error}</ErrorText>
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
    } catch (err) {
      const lastError = explain(err, "Couldn't update the list.");
      setStatus((s) => (s ? { ...s, lastError } : s));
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

/** Every job that waits for parts, most urgent first, at /parts. */
export function WaitingForParts() {
  const { data: rows, waiting } = useLoad<WaitingRow[]>("/parts/awaiting", "Couldn't load the parts.");
  return (
    <Page title="Parts" sub="Jobs that wait for parts, most urgent first">
      {FEATURES.itemSearch && <ItemListPanel />}
      {!rows ? (
        waiting
      ) : rows.length === 0 ? (
        <p className="muted">No jobs are waiting for parts.</p>
      ) : (
        <ul className="list">
          {rows.map((r) => (
            <li key={r.jobId}>
              <Link className="item" to={`/jobs/${jobRef(r.jobNumber)}`}>
                <strong>{jobRef(r.jobNumber)} {r.customerName}</strong>
                <span className="pills">
                  {r.partsIn && <Pill tone="good">All parts are here</Pill>}
                  {r.overdue && <Pill tone="bad">Overdue</Pill>}
                  {!r.ordered && <Pill tone="hot">Not ordered yet</Pill>}
                </span>
                <span>{[r.applianceType, r.suburb].filter(Boolean).join(", ")}</span>
                <span className="muted small">
                  {r.outstanding.map((o) => (
                    <span key={o.id} className="line">{partText(o)}, {o.supplier}, {o.expectedDate ? (o.overdue ? `was due ${dayLabel(o.expectedDate)}` : `due ${dayLabel(o.expectedDate)}`) : "no date"}</span>
                  ))}
                  {r.needed.map((n) => <span key={n.id} className="line">Needed: {partText(n)}</span>)}
                  {r.fromBigin && <span className="line">Parts from Bigin</span>}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}
