import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FEATURES } from "../domain/features";
import { isOpen } from "../domain/job-lifecycle";
import { jobRef } from "../domain/job-number";
import { nextStatus, OPEN_STATUSES, statusBefore, type PartStatus } from "../domain/part-status";
import { partText } from "../domain/part-text";
import { api } from "./api";
import { Link, setQuery, useAddress } from "./router";
import { dayLabel } from "./Schedule";
import { ErrorText, explain, Loading, Page, Pill, PrivateNumberNote, say, useLoad } from "./ui";

/** One part on a job, from needed to fitted. */
interface JobPart {
  id: string;
  status: PartStatus;
  partNumber: string;
  description: string;
  quantity: number;
  supplier: string | null;
  orderNumber: string | null;
  expectedDate: string | null;
  late: boolean;
  since: number | null;
  /** How often the wrong one came. */
  wrong: number;
  wrongNote: string | null;
}
interface ListedPart extends JobPart {
  jobId: string;
  jobNumber: number;
  customerName: string;
  /** How many parts of this job stand in the same place. */
  together: number;
  fromBigin: boolean;
}

const ERRORS: Record<string, string> = {
  invalid_part: "A part needs a name of up to 200 characters and a quantity of 1 or more. Its number can have up to 60.",
  invalid_expected_date: "That date isn't valid.",
  too_long: "That's too long. Make it shorter.",
  job_not_open: "This job is closed.",
  part_moved: "Somebody else just moved this part. Open the page again to see where it is.",
  part_in_report: "This part is in a visit report. Correct the report to take it off.",
  change_in_bigin: "This job is still kept in Bigin.",
};
const tone = (p: JobPart) => (p.late ? "bad" : p.status === "Arrived" ? "good" : p.status === "Fitted" ? undefined : "warn");
const shortDay = (at: number) => new Date(at).toLocaleDateString("en-ZA", { day: "numeric", month: "short", timeZone: "Africa/Johannesburg" });

const sentence = (words: (string | null | false)[]) => words.filter(Boolean).join(", ").replace(/^./, (c) => c.toUpperCase());
/** The order that a part is on: who from, under which number, and when it should be here. */
function orderLine(p: JobPart): string {
  if (p.status !== "Ordered" && p.status !== "Arrived") return "";
  const due = p.status === "Arrived" ? "" : p.expectedDate ? `${p.late ? "was due" : "due"} ${dayLabel(p.expectedDate)}` : "no arrival date yet";
  return sentence([p.supplier, p.orderNumber && `order ${p.orderNumber}`, due]);
}

/** What the office can do with one part. `together` is how many parts of the job stand in the same place. */
function PartActions({ jobId, part: p, together, onDone }: { jobId: string; part: JobPart; together: number; onDone: (jobStatus: string | null, to: PartStatus | null) => void }) {
  const [form, setForm] = useState<"order" | "wrong" | "change" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const next = nextStatus(p.status);
  const before = statusBefore(p.status);

  async function run(work: () => Promise<[saved: string, jobStatus: string | null, to: PartStatus | null]>) {
    setBusy(true);
    setError(null);
    try {
      const [saved, jobStatus, to] = await work();
      setForm(null);
      say(saved);
      onDone(jobStatus, to);
    } catch (err) {
      setError(explain(err, "Couldn't save that.", ERRORS));
    } finally {
      setBusy(false);
    }
  }
  const move = (to: PartStatus, all: boolean, order: object = {}) =>
    run(async () => {
      const { jobStatus } = await api<{ jobStatus: string }>("POST", `/jobs/${jobId}/parts/move`, { from: p.status, to, ...(all ? {} : { parts: [p.id] }), ...order });
      return [`${all ? `${together} parts` : p.description}: ${to.toLowerCase()}`, jobStatus, to];
    });

  if (form === "order") return <OrderForm others={together - 1} busy={busy} error={error} onCancel={() => setForm(null)} onSave={(all, order) => move("Ordered", all, order)} />;
  if (form === "wrong") {
    return (
      <WrongForm
        busy={busy}
        error={error}
        onCancel={() => setForm(null)}
        onSave={(note) => run(async () => [`${p.description} is needed again`, (await api<{ jobStatus: string }>("POST", `/parts/${p.id}/wrong`, { note })).jobStatus, "Needed"])}
      />
    );
  }
  if (form === "change") {
    return (
      <ChangeForm part={p} busy={busy} error={error} onCancel={() => setForm(null)} onSave={(changes) => run(async () => (await api("PATCH", `/parts/${p.id}`, changes), ["Saved", null, null]))}>
        {before && <button type="button" className="link" disabled={busy} onClick={() => move(before, false)}>Back to {before.toLowerCase()}</button>}
        <button
          type="button"
          className="link danger"
          disabled={busy}
          onClick={() => { if (confirm(`Remove ${partText(p)}?`)) void run(async () => (await api("DELETE", `/parts/${p.id}`), ["The part is removed", null, null])); }}
        >
          Remove this part
        </button>
      </ChangeForm>
    );
  }
  return (
    <>
      <div className="row-actions">
        {next && <button className="secondary" disabled={busy} onClick={() => (next === "Ordered" ? setForm("order") : move(next, false))}>Mark as {next.toLowerCase()}</button>}
        {next && next !== "Ordered" && together > 1 && <button className="secondary" disabled={busy} onClick={() => move(next, true)}>Mark all {together} of this job</button>}
        {p.status === "Arrived" && <button className="secondary" onClick={() => setForm("wrong")}>It's the wrong part</button>}
        {(p.status === "Needed" || p.status === "Quoted") && <button className="link" onClick={() => setForm("order")}>Already ordered</button>}
        <button className="link" onClick={() => setForm("change")}>Change</button>
      </div>
      <ErrorText>{error}</ErrorText>
    </>
  );
}

/** `others` is how many more parts of the job stand in the same place. */
function OrderForm({ others, busy, error, onCancel, onSave }: { others: number; busy: boolean; error: string | null; onCancel: () => void; onSave: (all: boolean, order: object) => void }) {
  const [all, setAll] = useState(true);
  const [supplier, setSupplier] = useState("");
  const [orderNumber, setOrderNumber] = useState("");
  const [expectedDate, setExpectedDate] = useState("");
  return (
    <form className="card stack" onSubmit={(e: FormEvent) => { e.preventDefault(); onSave(others > 0 && all, { supplier, orderNumber, expectedDate }); }}>
      <p className="muted small">Fill in what you know. You can add the rest later.</p>
      <div className="two-col">
        <label>Supplier<input maxLength={100} value={supplier} onChange={(e) => setSupplier(e.target.value)} /></label>
        <label>Order number in Zoho Books<input maxLength={60} autoComplete="off" value={orderNumber} onChange={(e) => setOrderNumber(e.target.value)} /></label>
      </div>
      <label>Expected<input type="date" value={expectedDate} onChange={(e) => setExpectedDate(e.target.value)} /></label>
      {others > 0 && (
        <label className="checkbox">
          <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} />
          {others === 1 ? "The other part of this job is on the same order" : `The other ${others} parts of this job are on the same order`}
        </label>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Mark as ordered"}</button>
      </div>
    </form>
  );
}

function WrongForm({ busy, error, onCancel, onSave }: { busy: boolean; error: string | null; onCancel: () => void; onSave: (note: string) => void }) {
  const [note, setNote] = useState("");
  return (
    <form className="card stack" onSubmit={(e: FormEvent) => { e.preventDefault(); onSave(note); }}>
      <label>What was wrong with it?<input maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Such as: the board for the older model" /></label>
      <PrivateNumberNote text={note} />
      <p className="muted small">The part goes back to Needed.</p>
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "It's the wrong part"}</button>
      </div>
    </form>
  );
}

function ChangeForm({ part: p, busy, error, onCancel, onSave, children }: { part: JobPart; busy: boolean; error: string | null; onCancel: () => void; onSave: (changes: object) => void; children: ReactNode }) {
  const onOrder = p.status === "Ordered" || p.status === "Arrived";
  const [f, setF] = useState({ description: p.description, partNumber: p.partNumber, quantity: p.quantity, supplier: p.supplier ?? "", orderNumber: p.orderNumber ?? "", expectedDate: p.expectedDate ?? "", wrongNote: p.wrongNote ?? "" });
  const set = (changes: Partial<typeof f>) => setF({ ...f, ...changes });
  function submit(e: FormEvent) {
    e.preventDefault();
    const { supplier, orderNumber, expectedDate, wrongNote, ...part } = f;
    onSave({ ...part, ...(onOrder && { supplier, orderNumber, expectedDate }), ...(p.wrong > 0 && { wrongNote }) });
  }
  return (
    <form className="card stack" onSubmit={submit}>
      <label>Part<input required maxLength={200} value={f.description} onChange={(e) => set({ description: e.target.value })} /></label>
      <div className="two-col">
        <label>Part number<input autoCapitalize="characters" autoComplete="off" maxLength={60} value={f.partNumber} onChange={(e) => set({ partNumber: e.target.value })} /></label>
        <label>How many<input type="number" required min={1} max={999} value={f.quantity} onChange={(e) => set({ quantity: Number(e.target.value) })} /></label>
      </div>
      {onOrder && (
        <>
          <div className="two-col">
            <label>Supplier<input maxLength={100} value={f.supplier} onChange={(e) => set({ supplier: e.target.value })} /></label>
            <label>Order number in Zoho Books<input maxLength={60} autoComplete="off" value={f.orderNumber} onChange={(e) => set({ orderNumber: e.target.value })} /></label>
          </div>
          <label>Expected<input type="date" value={f.expectedDate} onChange={(e) => set({ expectedDate: e.target.value })} /></label>
        </>
      )}
      {p.wrong > 0 && <label>What was wrong with the last one?<input maxLength={500} value={f.wrongNote} onChange={(e) => set({ wrongNote: e.target.value })} /></label>}
      <PrivateNumberNote text={`${f.description} ${f.wrongNote}`} />
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save"}</button>
      </div>
      <div className="row fit">{children}</div>
    </form>
  );
}

/** What the last one that came was, when it was the wrong part. */
const WrongLine = ({ part: p }: { part: JobPart }) =>
  p.wrong === 0 ? null : <div className="muted small">{p.wrong === 1 ? "The wrong part came before" : `The wrong part came ${p.wrong} times`}{p.wrongNote ? `: ${p.wrongNote}` : ""}</div>;

/** The next step once nothing is missing: the client hears that the parts are here. */
const AllHere = ({ of, job }: { of: string; job: string }) => (
  <div className="card stack" role="status">
    <p>All parts for {of} are here. Book the return visit, and tell the client.</p>
    <Link className="button secondary" to={`/jobs/${job}/message`}>Write the message</Link>
  </div>
);

/** The parts of one Job, and adding one. */
export function JobPartsSection({ jobId, job, status, fromBigin, onChanged }: { jobId: string; job: string; status: string; fromBigin: boolean; onChanged: () => void }) {
  const { data: parts, reload, waiting } = useLoad<JobPart[]>(`/jobs/${jobId}/parts`, "Couldn't load the parts.");
  const [adding, setAdding] = useState(false);
  const open = isOpen(status) && !fromBigin;
  const changed = async () => {
    await reload();
    onChanged();
  };
  // The job can move from the top of the page too, which moves its parts.
  const first = useRef(true);
  useEffect(() => {
    if (first.current) first.current = false;
    else void reload();
  }, [status]);
  const waitingFor = parts?.filter((p) => p.status !== "Fitted") ?? [];

  return (
    <section id="parts" tabIndex={-1}>
      <h2>Parts</h2>
      {!parts && waiting}
      {status === "To book" && waitingFor.length > 0 && waitingFor.every((p) => p.status === "Arrived") && (
        <AllHere of="this job" job={job} />
      )}
      {parts?.length === 0 && <p className="muted">No parts on this job.</p>}
      <ul className="list">
        {parts?.map((p) => (
          <li key={p.id} className="part">
            <div>
              <strong>{partText(p)}</strong> <Pill tone={tone(p)}>{p.late ? "Late" : p.status}</Pill>
              <div className="muted small">{sentence([orderLine(p), p.since !== null && `${p.status.toLowerCase()} on ${shortDay(p.since)}`])}</div>
              <WrongLine part={p} />
            </div>
            {open && p.status !== "Fitted" && <PartActions key={p.status} jobId={jobId} part={p} together={parts.filter((o) => o.status === p.status).length} onDone={changed} />}
          </li>
        ))}
      </ul>
      {open && (adding ? <AddPart jobId={jobId} onClose={() => setAdding(false)} onAdded={changed} /> : <button className="secondary" onClick={() => setAdding(true)}>Add a part</button>)}
    </section>
  );
}

function AddPart({ jobId, onClose, onAdded }: { jobId: string; onClose: () => void; onAdded: () => void }) {
  const [description, setDescription] = useState("");
  const [partNumber, setPartNumber] = useState("");
  const [quantity, setQuantity] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api("POST", `/jobs/${jobId}/parts`, { description, partNumber, quantity });
      say(`${description.trim()} is added`);
      onClose();
      onAdded();
    } catch (err) {
      setError(explain(err, "Couldn't add the part.", ERRORS));
      setBusy(false);
    }
  }
  return (
    <form className="card stack" onSubmit={submit}>
      <label>Part<input required maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} /></label>
      <div className="two-col">
        <label>Part number, if you know it<input autoCapitalize="characters" autoComplete="off" maxLength={60} value={partNumber} onChange={(e) => setPartNumber(e.target.value)} /></label>
        <label>How many<input type="number" required min={1} max={999} value={quantity} onChange={(e) => setQuantity(Number(e.target.value))} /></label>
      </div>
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={onClose}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Add the part"}</button>
      </div>
    </form>
  );
}

interface PartsPage {
  counts: Record<string, number>;
  parts: ListedPart[];
  page: number;
  more: boolean;
}

/** Every part that isn't fitted yet, late ones first, at /parts. `?status=Ordered` shows one step. */
export function PartsList() {
  const address = useAddress();
  const only = OPEN_STATUSES.find((s) => s === address.query.get("status")) ?? null;
  const [list, setList] = useState<(PartsPage & { of: string }) | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  /** A job that has everything now, for the message to its client. */
  const [ready, setReady] = useState<string | null>(null);
  const of = only ?? "All";
  const latest = useRef(of);
  latest.current = of;

  const read = (page: number) => api<PartsPage>("GET", `/parts?page=${page}${only ? `&status=${only}` : ""}`);
  /** Reads as many pages again as are open, so that nobody loses their place. */
  async function load(pages = 1) {
    try {
      const all = await Promise.all(Array.from({ length: pages }, (_, i) => read(i + 1)));
      if (latest.current === of) setList({ ...all.at(-1)!, of, parts: all.flatMap((p) => p.parts) });
      setError(null);
    } catch (err) {
      setError(explain(err, "Couldn't load the parts."));
    }
  }
  useEffect(() => void load(), [of]);
  async function more() {
    setBusy(true);
    await load(list!.page + 1);
    setBusy(false);
  }

  const shown = list?.of === of ? list : null;
  const total = list && Object.values(list.counts).reduce((a, b) => a + b, 0);
  return (
    <Page title="Parts" sub="Move each part along as it happens">
      {FEATURES.itemSearch && <ItemListPanel />}
      <div className="chips scroll" role="group" aria-label="Which step">
        <button type="button" aria-pressed={!only} onClick={() => setQuery({ status: null })}>All {total ?? ""}</button>
        {OPEN_STATUSES.map((s) => <button key={s} type="button" aria-pressed={only === s} onClick={() => setQuery({ status: s })}>{s} {list?.counts[s] ?? ""}</button>)}
      </div>
      {ready && <AllHere of={ready} job={ready} />}
      <ErrorText>{error}</ErrorText>
      {!shown && !error && <Loading />}
      {shown?.parts.length === 0 && <p className="muted">{only ? "No parts in this step." : "No job waits for a part."}</p>}
      <ul className="list">
        {shown?.parts.map((p) => (
          <li key={p.id} className="part">
            <div>
              <strong>{partText(p)}</strong> <Pill tone={tone(p)}>{p.late ? "Late" : p.status}</Pill>
              <div className="small"><Link to={`/jobs/${jobRef(p.jobNumber)}`}>{jobRef(p.jobNumber)}</Link> {p.customerName}</div>
              <div className="muted small">{orderLine(p)}</div>
              <WrongLine part={p} />
            </div>
            {p.fromBigin ? (
              <p className="muted small">This job is still kept in Bigin.</p>
            ) : (
              <PartActions
                key={p.status}
                jobId={p.jobId}
                part={p}
                together={p.together}
                onDone={(status, to) => {
                  setReady(to === "Arrived" && status === "To book" ? jobRef(p.jobNumber) : null);
                  void load(shown.page);
                }}
              />
            )}
          </li>
        ))}
      </ul>
      {shown?.more && <button className="secondary" disabled={busy} onClick={more}>{busy ? "Loading…" : "Show more"}</button>}
    </Page>
  );
}

interface ItemListStatus {
  count: number;
  refreshedAt: number | null;
  lastError: string | null;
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
