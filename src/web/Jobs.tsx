import { useEffect, useState, type FormEvent } from "react";
import { FEATURES } from "../domain/features";
import { api, ApiError } from "./api";
import type { Contact } from "./Contacts";
import { JobPartsSection } from "./Parts";
import { WarrantySection } from "./Warranty";
import { JobVisits } from "./Schedule";
import { km } from "./Travel";

export const LEAD_CHANNELS = ["Partner", "Website", "Google", "Repeat", "Word of mouth", "Other"] as const;
type Picklists = { applianceType: string[]; brand: string[]; faultCategory: string[] };
type ListKey = keyof Picklists;
const LIST_ROUTE: Record<ListKey, string> = { applianceType: "appliance-type", brand: "brand", faultCategory: "fault-category" };

export interface Job {
  id: string;
  number: number;
  status: string;
  customer: { id: string; name: string };
  payer: { id: string; name: string };
  partner: { id: string; name: string } | null;
  serviceAddress: { line: string; suburb: string };
  leadChannel: string;
  partnerReference: string | null;
  payerReference: string | null;
  warranty: boolean;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  outcome: string | null;
  nextStatuses: string[];
  partsNeeded: boolean;
  partsIn: boolean;
  travel: { totalKm: number; visitsMissingKm: number };
  createdAt: number;
}

interface TimelineEntry {
  kind: string;
  at: number;
  by: string;
  from: string | null;
  to: string | null;
  outcome: string | null;
  note: string | null;
}

interface JobSummary {
  id: string;
  number: number;
  status: string;
  warranty: boolean;
  applianceType: string;
  reportedFault: string;
  serviceSuburb: string;
  customerName: string;
  partsNeeded: boolean;
  createdAt: number;
}

const CLOSING_OUTCOMES = ["Repaired", "Beyond economic repair", "Quote declined"];
const when = (ms: number) =>
  new Date(ms).toLocaleString("en-ZA", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", timeZone: "Africa/Johannesburg" });

export interface ContactJob {
  id: string;
  number: number;
  status: string;
  createdAt: number;
  applianceType: string;
  reportedFault: string;
  roles: string[];
}

const ERRORS: Record<string, string> = {
  lead_channel_required: "Choose how the lead came in.",
  partner_required: "Choose which Partner sent this lead.",
  appliance_type_required: "Choose the appliance type.",
  reported_fault_required: "Describe the reported fault.",
  service_address_required: "Enter the service address.",
  invalid_purchase_date: "The purchase date isn't a real date.",
  payer_not_found: "The Payer couldn't be found.",
};

function PicklistSelect({
  label, list, value, onChange, lists, onListsChange, required,
}: {
  label: string; list: ListKey; value: string; onChange: (v: string) => void; lists: Picklists; onListsChange: () => Promise<void>; required?: boolean;
}) {
  return (
    <label>
      {label}
      <select
        required={required}
        value={value}
        onChange={async (e) => {
          if (e.target.value !== "__add") return onChange(e.target.value);
          const added = prompt(`Add a new ${label.toLowerCase()}`)?.trim();
          if (!added) return;
          const res = await api<{ value: string }>("POST", `/picklists/${LIST_ROUTE[list]}`, { value: added });
          await onListsChange();
          onChange(res.value);
        }}
      >
        <option value="">{required ? "Choose…" : "—"}</option>
        {lists[list].map((v) => (
          <option key={v} value={v}>{v}</option>
        ))}
        <option value="__add">+ Add new…</option>
      </select>
    </label>
  );
}

export function NewJob({ customer, onCancel, onCreated }: { customer: Contact; onCancel: () => void; onCreated: (job: Job) => void }) {
  const [lists, setLists] = useState<Picklists>({ applianceType: [], brand: [], faultCategory: [] });
  const [partners, setPartners] = useState<Contact[]>([]);
  const [line, setLine] = useState(customer.addresses[0]?.line ?? "");
  const [suburb, setSuburb] = useState(customer.addresses[0]?.suburb ?? "");
  const [type, setType] = useState("");
  const [fault, setFault] = useState("");
  const [leadChannel, setLeadChannel] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [partnerReference, setPartnerReference] = useState("");
  const [warranty, setWarranty] = useState(false);
  const [more, setMore] = useState(false);
  const [brand, setBrand] = useState("");
  const [model, setModel] = useState("");
  const [serial, setSerial] = useState("");
  const [purchaseDate, setPurchaseDate] = useState("");
  const [faultCategory, setFaultCategory] = useState("");
  const [payer, setPayer] = useState<Contact>(customer);
  const [payerReference, setPayerReference] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const loadLists = () => api<Picklists>("GET", "/picklists").then(setLists);
  useEffect(() => {
    loadLists();
    api<Contact[]>("GET", "/contacts?partners=true").then(setPartners);
  }, []);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const job = await api<Job>("POST", "/jobs", {
        customerId: customer.id,
        payerId: payer.id,
        serviceAddress: { line, suburb },
        leadChannel,
        partnerId: leadChannel === "Partner" ? partnerId : undefined,
        partnerReference,
        payerReference,
        warranty,
        appliance: { type, brand, model, serialNumber: serial, purchaseDate },
        reportedFault: fault,
        faultCategory,
      });
      onCreated(job);
    } catch (err) {
      setError((err instanceof ApiError && ERRORS[err.code]) || "Couldn't create the Job. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="stack">
      <h2>New Job for {customer.name}</h2>
      <div className="row">
        <label>
          Street address
          <input value={line} onChange={(e) => setLine(e.target.value)} />
        </label>
        <label>
          Suburb
          <input value={suburb} onChange={(e) => setSuburb(e.target.value)} />
        </label>
      </div>
      <PicklistSelect label="Appliance" list="applianceType" value={type} onChange={setType} lists={lists} onListsChange={loadLists} required />
      <label>
        Reported fault
        <textarea required rows={2} value={fault} onChange={(e) => setFault(e.target.value)} />
      </label>
      <fieldset className="stack">
        <legend>How did the lead come in?</legend>
        <div className="chips">
          {LEAD_CHANNELS.map((ch) => (
            <button type="button" key={ch} className={leadChannel === ch ? "" : "secondary"} onClick={() => setLeadChannel(ch)}>
              {ch}
            </button>
          ))}
        </div>
      </fieldset>
      {leadChannel === "Partner" && (
        <div className="row">
          <label>
            Partner
            <select required value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
              <option value="">Choose…</option>
              {partners.map((p) => (
                <option key={p.id} value={p.id}>{p.name}</option>
              ))}
            </select>
          </label>
          <label>
            Partner reference
            <input value={partnerReference} onChange={(e) => setPartnerReference(e.target.value)} placeholder="e.g. SMEG ticket no." />
          </label>
        </div>
      )}
      <div className="segmented">
        <button type="button" className={warranty ? "secondary" : ""} onClick={() => setWarranty(false)}>Private Job</button>
        <button type="button" className={warranty ? "" : "secondary"} onClick={() => setWarranty(true)}>Warranty Job</button>
      </div>

      <button type="button" className="link" onClick={() => setMore(!more)}>
        {more ? "− Fewer details" : "+ Brand, model, serial, Payer…"}
      </button>
      {more && (
        <div className="stack card">
          <div className="row">
            <PicklistSelect label="Brand" list="brand" value={brand} onChange={setBrand} lists={lists} onListsChange={loadLists} />
            <PicklistSelect label="Fault category" list="faultCategory" value={faultCategory} onChange={setFaultCategory} lists={lists} onListsChange={loadLists} />
          </div>
          <div className="row">
            <label>
              Model
              <input value={model} onChange={(e) => setModel(e.target.value.toUpperCase())} />
            </label>
            <label>
              Serial number
              <input value={serial} onChange={(e) => setSerial(e.target.value.toUpperCase())} />
            </label>
          </div>
          <label>
            Purchase date
            <input type="date" value={purchaseDate} onChange={(e) => setPurchaseDate(e.target.value)} />
          </label>
          <PayerPicker payer={payer} customer={customer} onChange={setPayer} />
          <label>
            Payer reference (work order / PO)
            <input value={payerReference} onChange={(e) => setPayerReference(e.target.value)} />
          </label>
        </div>
      )}
      {error && <p className="error" role="alert">{error}</p>}
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
        <button disabled={busy}>{busy ? "Creating…" : "Create Job"}</button>
      </div>
    </form>
  );
}

function PayerPicker({ payer, customer, onChange }: { payer: Contact; customer: Contact; onChange: (c: Contact) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Contact[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return setResults([]);
    const t = setTimeout(() => api<Contact[]>("GET", `/contacts?q=${encodeURIComponent(q)}`).then(setResults), 150);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="stack">
      <p>
        <strong>Payer:</strong> {payer.name}
        {payer.id !== customer.id && (
          <button type="button" className="link inline" onClick={() => onChange(customer)}> (reset to Customer)</button>
        )}
      </p>
      <label>
        Someone else pays? Find the owner or managing agent
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Phone number, name or email" />
      </label>
      {results.length > 0 && (
        <ul className="list">
          {results.map((c) => (
            <li key={c.id} className="clickable" onClick={() => { onChange(c); setQ(""); }}>
              {c.name}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function JobView({ id, onBack, onOpenContact }: { id: string; onBack: () => void; onOpenContact: (id: string) => void }) {
  const [job, setJob] = useState<Job | null>(null);
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [closing, setClosing] = useState<"Closed" | "Cancelled" | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = () => {
    api<Job>("GET", `/jobs/${id}`).then(setJob);
    api<TimelineEntry[]>("GET", `/jobs/${id}/timeline`).then(setTimeline);
  };
  useEffect(load, [id]);

  async function move(to: string, extra: { outcome?: string; note?: string } = {}) {
    setError(null);
    try {
      setJob(await api<Job>("POST", `/jobs/${id}/transition`, { to, ...extra }));
      setClosing(null);
      api<TimelineEntry[]>("GET", `/jobs/${id}/timeline`).then(setTimeline);
    } catch (err) {
      setError(
        err instanceof ApiError && err.code === "outcome_required"
          ? "Choose an outcome."
          : err instanceof ApiError && err.code === "serial_and_purchase_date_required"
            ? "Add the serial number and purchase date under SMEG warranty first. SMEG rejects claims without them."
            : "That move isn't allowed from here. Refresh and try again.",
      );
    }
  }

  if (!job) return <p className="muted">Loading…</p>;
  const moves = job.nextStatuses.filter((s) => s !== "Closed" && s !== "Cancelled");
  const a = job.appliance;
  return (
    <section className="stack">
      <button className="link back" onClick={onBack}>← Back</button>
      <div className="card stack">
        <h2>
          Job {job.number} <span className="tag">{job.status}</span> <span className="tag">{job.warranty ? "Warranty" : "Private"}</span>
          {job.partsNeeded && <span className="tag warn">Parts needed</span>}
          {job.partsIn && job.status === "Awaiting parts" && <span className="tag good">Parts in</span>}
        </h2>
        <p>
          <strong>{a.type}</strong>
          {a.brand ? ` · ${a.brand}` : ""}
          {a.model ? ` · ${a.model}` : ""}
          {a.serialNumber ? ` · S/N ${a.serialNumber}` : ""}
        </p>
        <p>{job.reportedFault}</p>
        {job.faultCategory && <p className="muted small">Fault category: {job.faultCategory}</p>}
        {job.outcome && <p><strong>Outcome:</strong> {job.outcome}</p>}
      </div>
      {job.nextStatuses.length > 0 && (
        <div className="card stack">
          <h3>Move to</h3>
          <div className="chips">
            {moves.map((s) => (
              <button key={s} className="secondary" onClick={() => move(s)}>{s}</button>
            ))}
            {job.nextStatuses.includes("Closed") && <button className="secondary" onClick={() => setClosing("Closed")}>Close…</button>}
            <button className="secondary danger" onClick={() => setClosing("Cancelled")}>Cancel Job…</button>
          </div>
          {closing && <CloseForm kind={closing} fromStatus={job.status} onCancel={() => setClosing(null)} onConfirm={(outcome, note) => move(closing, { outcome, note })} />}
          {error && <p className="error" role="alert">{error}</p>}
        </div>
      )}
      <div className="card stack">
        <p>
          <strong>Customer:</strong> <button className="link inline" onClick={() => onOpenContact(job.customer.id)}>{job.customer.name}</button>
        </p>
        <ServiceAddress job={job} onSaved={(j) => { setJob(j); load(); }} />
        {FEATURES.travelKm && (
          <p className="small">
            <strong>Travel:</strong> {km(job.travel.totalKm)} across all Visits
            {job.travel.visitsMissingKm > 0 && <span className="tag warn">{job.travel.visitsMissingKm} missing km</span>}
          </p>
        )}
        <p>
          <strong>Payer:</strong> <button className="link inline" onClick={() => onOpenContact(job.payer.id)}>{job.payer.name}</button>
          {job.payerReference ? ` · Ref ${job.payerReference}` : ""}
        </p>
        <p>
          <strong>Lead:</strong> {job.leadChannel}
          {job.partner && <> · <button className="link inline" onClick={() => onOpenContact(job.partner!.id)}>{job.partner.name}</button></>}
          {job.partnerReference ? ` · Ref ${job.partnerReference}` : ""}
        </p>
        {a.purchaseDate && <p className="muted small">Purchased {a.purchaseDate}</p>}
      </div>
      {FEATURES.warranty && job.warranty && <WarrantySection key={`${job.id}-${job.status}`} jobId={job.id} onChanged={load} />}
      <JobVisits jobId={job.id} open={job.nextStatuses.length > 0} onChanged={load} />
      <JobPartsSection jobId={job.id} status={job.status} canMoveToAwaitingParts={job.nextStatuses.includes("Awaiting parts")} onChanged={load} />
      <h3>Timeline</h3>
      <ol className="timeline">
        {timeline.map((e, i) => (
          <li key={i}>
            <span className="muted small">{when(e.at)} · {e.by}</span>
            {e.kind === "status" ? (
              <>
                <div>
                  {e.from ? `${e.from} → ${e.to}` : `Created as ${e.to}`}
                  {e.outcome && e.outcome !== "Cancelled" ? ` (${e.outcome})` : ""}
                </div>
                {e.note && <div className="muted small">{e.note}</div>}
              </>
            ) : (
              <div>{e.note}</div>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

/** The service address, with Edit for the Office. With travel km switched on, saving works out the Visits' km again. */
function ServiceAddress({ job, onSaved }: { job: Job; onSaved: (job: Job) => void }) {
  const [editing, setEditing] = useState(false);
  const [line, setLine] = useState(job.serviceAddress.line);
  const [suburb, setSuburb] = useState(job.serviceAddress.suburb);
  const [error, setError] = useState<string | null>(null);
  const open = job.status !== "Closed" && job.status !== "Cancelled";
  const text = [job.serviceAddress.line, job.serviceAddress.suburb].filter(Boolean).join(", ");

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      onSaved(await api<Job>("PATCH", `/jobs/${job.id}/service-address`, { line, suburb }));
      setEditing(false);
    } catch (err) {
      setError(err instanceof ApiError && err.code === "service_address_required" ? "Enter the street address or suburb." : "Couldn't save the address. Try again.");
    }
  }

  if (!editing) {
    return (
      <p>
        {text}{" "}
        {open && (
          <button className="link inline small" onClick={() => { setLine(job.serviceAddress.line); setSuburb(job.serviceAddress.suburb); setEditing(true); }}>
            Edit address
          </button>
        )}
      </p>
    );
  }
  return (
    <form className="stack" onSubmit={save}>
      <div className="row">
        <label>Street address<input value={line} onChange={(e) => setLine(e.target.value)} maxLength={200} autoFocus /></label>
        <label>Suburb<input value={suburb} onChange={(e) => setSuburb(e.target.value)} maxLength={100} /></label>
      </div>
      {FEATURES.travelKm && (
        <p className="muted small">Travel km for this Job's Visits will be worked out again, except km someone typed in{job.status === "Claimed" ? " (this Job is claimed, so its km stay as they are)" : ""}.</p>
      )}
      <div className="row">
        <button>Save address</button>
        <button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button>
      </div>
      {error && <p className="error" role="alert">{error}</p>}
    </form>
  );
}

function CloseForm({
  kind, fromStatus, onCancel, onConfirm,
}: { kind: "Closed" | "Cancelled"; fromStatus: string; onCancel: () => void; onConfirm: (outcome: string | undefined, note: string) => void }) {
  const repairedAllowed = fromStatus === "Invoiced" || fromStatus === "Claimed";
  const options = CLOSING_OUTCOMES.filter((o) => o !== "Repaired" || repairedAllowed);
  const [outcome, setOutcome] = useState(options[0] ?? "");
  const [note, setNote] = useState("");
  return (
    <div className="stack">
      {kind === "Closed" && (
        <label>
          Outcome
          <select value={outcome} onChange={(e) => setOutcome(e.target.value)}>
            {options.map((o) => <option key={o}>{o}</option>)}
          </select>
        </label>
      )}
      <label>
        Note {kind === "Cancelled" ? "(why is it cancelled?)" : "(optional)"}
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="row">
        <button className="secondary" onClick={onCancel}>Back</button>
        <button onClick={() => onConfirm(kind === "Closed" ? outcome : undefined, note)}>{kind === "Closed" ? "Close Job" : "Cancel Job"}</button>
      </div>
    </div>
  );
}

const FILTERS: { label: string; query: string }[] = [
  { label: "Open", query: "open=true" },
  { label: "New", query: "status=New" },
  { label: "Scheduled", query: "status=Scheduled" },
  { label: "Waiting", query: "status=Awaiting%20quote%20approval&status=Awaiting%20parts" },
  { label: "To bill", query: "status=Ready%20to%20invoice&status=Ready%20to%20claim" },
  { label: "All", query: "" },
];

export function JobList({ onOpen }: { onOpen: (id: string) => void }) {
  const [filter, setFilter] = useState(FILTERS[0]!);
  const [jobs, setJobs] = useState<JobSummary[] | null>(null);
  useEffect(() => {
    setJobs(null);
    api<JobSummary[]>("GET", `/jobs${filter.query ? `?${filter.query}` : ""}`).then(setJobs);
  }, [filter]);
  return (
    <section className="stack">
      <div className="chips">
        {FILTERS.map((f) => (
          <button key={f.label} className={f === filter ? "" : "secondary"} onClick={() => setFilter(f)}>{f.label}</button>
        ))}
      </div>
      {jobs === null ? (
        <p className="muted">Loading…</p>
      ) : jobs.length === 0 ? (
        <p className="muted">No Jobs here.</p>
      ) : (
        <ul className="list">
          {jobs.map((j) => (
            <li key={j.id} className="clickable" onClick={() => onOpen(j.id)}>
              <div>
                <strong>Job {j.number}</strong> <span className="tag">{j.status}</span>
                {j.warranty && <span className="tag">Warranty</span>}
                {j.partsNeeded && <span className="tag warn">Parts needed</span>}
                <div className="muted small">
                  {j.customerName} · {j.serviceSuburb} · {j.applianceType} · {j.reportedFault}
                </div>
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

export function ContactJobs({ contactId, onOpen }: { contactId: string; onOpen: (jobId: string) => void }) {
  const [jobs, setJobs] = useState<ContactJob[] | null>(null);
  useEffect(() => {
    api<ContactJob[]>("GET", `/contacts/${contactId}/jobs`).then(setJobs);
  }, [contactId]);
  if (!jobs) return null;
  if (jobs.length === 0) return <p className="muted">No Jobs yet.</p>;
  return (
    <ul className="list">
      {jobs.map((j) => (
        <li key={j.id} className="clickable" onClick={() => onOpen(j.id)}>
          <div>
            <strong>Job {j.number}</strong> <span className="tag">{j.status}</span>
            <div className="muted small">
              {j.applianceType} · {j.reportedFault}
              {j.roles.includes("Customer") ? "" : ` · as ${j.roles.join(", ")}`}
            </div>
          </div>
        </li>
      ))}
    </ul>
  );
}
