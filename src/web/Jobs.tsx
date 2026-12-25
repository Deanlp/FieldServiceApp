import { useEffect, useState, type FormEvent, type ReactNode } from "react";
import { FEATURES } from "../domain/features";
import { CLOSING_REASONS, isOpen, JOB_STATUSES } from "../domain/job-lifecycle";
import { jobRef } from "../domain/job-number";
import { api } from "./api";
import type { Contact } from "./Contacts";
import { JobPartsSection } from "./Parts";
import { Link, navigate, setQuery, useAddress } from "./router";
import { dayLabel, JobVisits } from "./Schedule";
import { km } from "./Travel";
import { applianceName, ErrorText, explain, Page, Pill, say, StatusPill, useLoad } from "./ui";
import { WarrantySection } from "./Warranty";

type Picklists = { applianceType: string[]; brand: string[]; faultCategory: string[] };
type ListKey = keyof Picklists;
const LIST_ROUTE: Record<ListKey, string> = { applianceType: "appliance-type", brand: "brand", faultCategory: "fault-category" };

export interface Partner {
  id: string;
  name: string;
  /** The jobs of this partner ask for a photo of the signed release form. */
  showsReleaseForm: boolean;
  /** Finished warranty jobs of this partner wait for the monthly claim. */
  joinsSmegClaim: boolean;
}

export interface Job {
  id: string;
  number: number;
  status: string;
  customer: { id: string; name: string };
  payer: { id: string; name: string };
  partner: Partner | null;
  serviceAddress: { line: string; suburb: string };
  partnerReference: string | null;
  payerReference: string | null;
  warranty: boolean;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  labels: string[];
  feeBeforeVisit: boolean;
  feePaidAt: number | null;
  closingReason: string | null;
  closedOn: string | null;
  partsNeeded: boolean;
  partsIn: boolean;
  travel: { totalKm: number; visitsMissingKm: number };
  createdAt: number;
  /** Copied from Bigin and still changed there. */
  fromBigin: boolean;
  bigin: { stage: string; serviceReport: string | null; note: string | null; parts: string | null } | null;
}

interface TimelineEntry {
  kind: string;
  at: number;
  by: string;
  from: string | null;
  to: string | null;
  closingReason: string | null;
  note: string | null;
}

interface JobSummary {
  id: string;
  number: number;
  status: string;
  labels: string[];
  warranty: boolean;
  applianceType: string;
  reportedFault: string;
  serviceSuburb: string;
  customerName: string;
  partsNeeded: boolean;
  createdAt: number;
}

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
  partner_not_available: "That partner has been switched off. Choose another one.",
  warranty_partner_required: "Choose the partner that pays for the warranty.",
  appliance_type_required: "Choose the appliance type.",
  reported_fault_required: "Describe the reported fault.",
  service_address_required: "Enter the service address.",
  invalid_purchase_date: "The purchase date isn't a real date.",
  payer_not_found: "The billing contact couldn't be found. Choose one again.",
  reason_required: "Choose a reason.",
  change_in_bigin: "This job comes from Bigin. Change it there, or press Work on this job here.",
  serial_and_purchase_date_required: "Add the serial number and purchase date under SMEG warranty first. SMEG rejects claims without them.",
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
          try {
            const res = await api<{ value: string }>("POST", `/picklists/${LIST_ROUTE[list]}`, { value: added });
            await onListsChange();
            onChange(res.value);
          } catch (err) {
            say(explain(err, `Couldn't add "${added}".`));
          }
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

/** Its finished repair waits for the monthly SMEG claim. */
const joinsClaim = (job: Job) => job.warranty && job.partner?.joinsSmegClaim === true;

/** A new job for one contact, at /people/:id/new-job. */
export function NewJob({ contactId }: { contactId: string }) {
  const { data, waiting } = useLoad<Contact>(`/contacts/${contactId}`, "Couldn't load the contact.");
  return (
    <Page title="New job" sub={data ? `For ${data.name}` : ""} back={{ to: `/people/${contactId}`, label: data?.name ?? "Contact" }}>
      {data ? <NewJobForm customer={data} /> : waiting}
    </Page>
  );
}

function NewJobForm({ customer }: { customer: Contact }) {
  const [lists, setLists] = useState<Picklists>({ applianceType: [], brand: [], faultCategory: [] });
  const [partners, setPartners] = useState<Partner[]>([]);
  const [line, setLine] = useState(customer.addresses[0]?.line ?? "");
  const [suburb, setSuburb] = useState(customer.addresses[0]?.suburb ?? "");
  const [type, setType] = useState("");
  const [fault, setFault] = useState("");
  const [partnerId, setPartnerId] = useState("");
  const [partnerReference, setPartnerReference] = useState("");
  const [warranty, setWarranty] = useState(false);
  const [feeFirst, setFeeFirst] = useState<boolean | null>(null); // null: nobody has chosen, so follow who pays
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

  const clientPaysFirst = feeFirst ?? (!warranty && !partnerId);
  const loadLists = () => api<Picklists>("GET", "/picklists").then(setLists);
  useEffect(() => {
    Promise.all([loadLists(), api<Partner[]>("GET", "/partners").then(setPartners)]).catch((err) => setError(explain(err, "Couldn't load the lists to choose from.")));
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
        partnerId: partnerId || undefined,
        partnerReference: partnerId ? partnerReference : undefined,
        payerReference,
        warranty,
        feeBeforeVisit: clientPaysFirst,
        appliance: { type, brand, model, serialNumber: serial, purchaseDate },
        reportedFault: fault,
        faultCategory,
      });
      say(`${jobRef(job.number)} is saved`);
      navigate(`/jobs/${jobRef(job.number)}`, { replace: true });
    } catch (err) {
      setError(explain(err, "Couldn't create the job.", ERRORS));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="stack form">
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
        Problem
        <textarea required rows={2} value={fault} onChange={(e) => setFault(e.target.value)} />
      </label>
      <div className="row">
        <label>
          Partner
          <select required={warranty} value={partnerId} onChange={(e) => setPartnerId(e.target.value)}>
            <option value="">None, came direct</option>
            {partners.map((p) => (
              <option key={p.id} value={p.id}>{p.name}</option>
            ))}
          </select>
        </label>
        {partnerId && (
          <label>
            Partner number
            <input value={partnerReference} onChange={(e) => setPartnerReference(e.target.value)} placeholder="Such as the SMEG ticket" />
          </label>
        )}
      </div>
      <div className="chips" role="group" aria-label="Who pays for the repair">
        <button type="button" aria-pressed={!warranty} onClick={() => setWarranty(false)}>Private job</button>
        <button type="button" aria-pressed={warranty} onClick={() => setWarranty(true)}>Warranty job</button>
      </div>
      <label className="checkbox">
        <input type="checkbox" checked={clientPaysFirst} onChange={(e) => setFeeFirst(e.target.checked)} />
        The client pays the assessment fee before the visit
      </label>

      <button type="button" className="link" onClick={() => setMore(!more)}>
        {more ? "− Fewer details" : "+ Make, model, serial number, billing contact"}
      </button>
      {more && (
        <div className="stack card">
          <div className="row">
            <PicklistSelect label="Make" list="brand" value={brand} onChange={setBrand} lists={lists} onListsChange={loadLists} />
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
            Billing contact's own number, such as a work order
            <input value={payerReference} onChange={(e) => setPayerReference(e.target.value)} />
          </label>
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={() => navigate(`/people/${customer.id}`, { replace: true })}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save the job"}</button>
      </div>
    </form>
  );
}

function PayerPicker({ payer, customer, onChange }: { payer: Contact; customer: Contact; onChange: (c: Contact) => void }) {
  const [q, setQ] = useState("");
  const [results, setResults] = useState<Contact[]>([]);
  useEffect(() => {
    if (q.trim().length < 2) return setResults([]);
    const t = setTimeout(() => api<Contact[]>("GET", `/contacts?q=${encodeURIComponent(q)}`).then(setResults, () => setResults([])), 150);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <div className="stack">
      <p>
        <strong>Billing contact:</strong> {payer.name}{" "}
        {payer.id !== customer.id && (
          <button type="button" className="link inline" onClick={() => onChange(customer)}>Use {customer.name}</button>
        )}
      </p>
      <label>
        Someone else pays? Find the owner or managing agent
        <input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Phone number, name or email" />
      </label>
      {results.length > 0 && (
        <ul className="list">
          {results.map((c) => (
            <li key={c.id}><button type="button" className="link" onClick={() => { onChange(c); setQ(""); }}>{c.name}</button></li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One job, at /jobs/AR9010. `job` is that number, or the job's id. */
export function JobView({ job: address }: { job: string }) {
  const { data: job, setData: setJob, reload, waiting } = useLoad<Job>(`/jobs/${address}`, "Couldn't open this job.");
  if (!job) return <Page title={/^AR\d+$/i.test(address) ? address.toUpperCase() : "Job"} back={{ to: "/jobs", label: "Jobs" }}>{waiting}</Page>;
  return <JobPage job={job} setJob={setJob} reload={reload} />;
}

function JobPage({ job, setJob, reload }: { job: Job; setJob: (job: Job) => void; reload: () => Promise<void> }) {
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  const loadTimeline = () => api<TimelineEntry[]>("GET", `/jobs/${job.id}/timeline`).then(setTimeline, () => {});
  useEffect(() => void loadTimeline(), [job.id]);
  const load = () => {
    void reload();
    void loadTimeline();
  };

  async function save(path: "step" | "transition", body: { step?: string; to?: string; reason?: string; note?: string }) {
    setError(null);
    try {
      const saved = await api<Job>("POST", `/jobs/${job.id}/${path}`, body);
      setJob(saved);
      say(saved.status === job.status ? "Saved" : saved.status === "Closed" ? "The job is closed" : `Moved to ${saved.status}`);
    } catch (err) {
      setError(explain(err, "That didn't work.", ERRORS));
    }
    void loadTimeline();
  }

  const a = job.appliance;
  return (
    <Page
      title={jobRef(job.number)}
      sub={`${applianceName(a)}, ${job.customer.name}`}
      back={{ to: "/jobs", label: "Jobs" }}
      pills={
        <>
          <StatusPill status={job.status} />
          {job.labels.map((l) => <Pill key={l} tone="warn">{l}</Pill>)}
          {job.partsNeeded && <Pill tone="warn">Parts needed</Pill>}
          {job.warranty && <Pill>Warranty</Pill>}
        </>
      }
    >
      {job.fromBigin ? (
        <FromBigin job={job} onHere={(j) => { setJob(j); void loadTimeline(); }} />
      ) : (
        <NextStep key={`${job.status}-${job.labels.join()}`} job={job} error={error} onSave={save} />
      )}
      <div className="columns">
        <div>
          <section>
            <h2>The problem</h2>
            <p className="notes">{job.reportedFault}</p>
            {job.faultCategory && <p className="muted small">Fault category: {job.faultCategory}</p>}
          </section>
          {FEATURES.warranty && job.warranty && <WarrantySection key={`${job.id}-${job.status}`} jobId={job.id} onChanged={load} />}
          {job.bigin?.serviceReport && (
            <section>
              <h2>Service report from Bigin</h2>
              <p className="notes">{job.bigin.serviceReport}</p>
            </section>
          )}
          <JobVisits jobId={job.id} open={isOpen(job.status) && !job.fromBigin} feeDue={job.labels.includes("Waiting for fee")} onChanged={load} />
          <JobPartsSection jobId={job.id} status={job.status} fromBigin={job.fromBigin} bigin={job.bigin?.parts ?? null} onChanged={load} />
        </div>
        <div>
          <section>
            <h2>People</h2>
            <dl>
              <dt>At the address</dt>
              <dd><Link to={`/people/${job.customer.id}`}>{job.customer.name}</Link></dd>
              <dt>Address</dt>
              <dd><ServiceAddress job={job} onSaved={(j) => { setJob(j); load(); }} /></dd>
              {FEATURES.travelKm && (
                <>
                  <dt>Travel</dt>
                  <dd>{km(job.travel.totalKm)} for all visits {job.travel.visitsMissingKm > 0 && <Pill tone="warn">{job.travel.visitsMissingKm} missing km</Pill>}</dd>
                </>
              )}
              <dt>Billing contact</dt>
              <dd>
                <Link to={`/people/${job.payer.id}`}>{job.payer.name}</Link>
                {job.payerReference && <span className="muted small"> Number {job.payerReference}</span>}
              </dd>
              <dt>Partner</dt>
              <dd>{job.partner ? job.partner.name : "None, came direct"}{job.partnerReference && <span className="muted small"> Number {job.partnerReference}</span>}</dd>
              <dt>Assessment fee</dt>
              <dd>
                {!job.feeBeforeVisit ? "None before the visit" : job.feePaidAt ? "Paid" : "Client pays before the visit, not paid yet"}
                {job.feeBeforeVisit && job.feePaidAt && isOpen(job.status) && <> <button className="link inline small" onClick={() => save("step", { step: "feeNotPaid" })}>Not paid after all</button></>}
              </dd>
            </dl>
          </section>
          <section>
            <h2>Appliance</h2>
            <dl>
              <dt>Type</dt><dd>{a.type}</dd>
              <dt>Make</dt><dd>{a.brand ?? "Not set"}</dd>
              <dt>Model</dt><dd>{a.model ?? "Not set"}</dd>
              <dt>Serial number</dt><dd>{a.serialNumber ?? "Not set"}</dd>
              {a.purchaseDate && <><dt>Bought</dt><dd>{a.purchaseDate}</dd></>}
            </dl>
            {job.bigin?.note && <p className="notes muted small">{job.bigin.note}</p>}
          </section>
        </div>
      </div>
      <details>
        <summary>History</summary>
        <ol className="timeline">
          {timeline.map((e, i) => (
            <li key={i}>
              <span className="muted small">{when(e.at)}, {e.by}</span>
              {e.kind === "status" ? (
                <>
                  <div>
                    {e.from ? `${e.from} to ${e.to}` : `Created as ${e.to}`}
                    {e.closingReason ? ` (${e.closingReason})` : ""}
                  </div>
                  {e.note && <div className="muted small">{e.note}</div>}
                </>
              ) : (
                <div>{e.note}</div>
              )}
            </li>
          ))}
        </ol>
      </details>
    </Page>
  );
}

/** The service address, with Edit for the Office. With travel km switched on, saving works out the Visits' km again. */
function ServiceAddress({ job, onSaved }: { job: Job; onSaved: (job: Job) => void }) {
  const [editing, setEditing] = useState(false);
  const [line, setLine] = useState(job.serviceAddress.line);
  const [suburb, setSuburb] = useState(job.serviceAddress.suburb);
  const [error, setError] = useState<string | null>(null);
  const open = isOpen(job.status) && !job.fromBigin;
  const text = [job.serviceAddress.line, job.serviceAddress.suburb].filter(Boolean).join(", ") || "No address";

  async function save(e: FormEvent) {
    e.preventDefault();
    setError(null);
    try {
      onSaved(await api<Job>("PATCH", `/jobs/${job.id}/service-address`, { line, suburb }));
      setEditing(false);
      say("The address is saved");
    } catch (err) {
      setError(explain(err, "Couldn't save the address.", { service_address_required: "Enter the street address or suburb." }));
    }
  }

  if (!editing) {
    return (
      <>
        {text}{" "}
        {open && (
          <button className="link inline small" onClick={() => { setLine(job.serviceAddress.line); setSuburb(job.serviceAddress.suburb); setEditing(true); }}>
            Edit address
          </button>
        )}
      </>
    );
  }
  return (
    <form className="stack" onSubmit={save}>
      <div className="row">
        <label>Street address<input value={line} onChange={(e) => setLine(e.target.value)} maxLength={200} autoFocus /></label>
        <label>Suburb<input value={suburb} onChange={(e) => setSuburb(e.target.value)} maxLength={100} /></label>
      </div>
      {FEATURES.travelKm && (
        <p className="muted small">Travel km for this job's visits will be worked out again, except km someone typed in.</p>
      )}
      <ErrorText>{error}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={() => setEditing(false)}>Cancel</button>
        <button>Save address</button>
      </div>
    </form>
  );
}

/** A job that is still worked on in Bigin: what it says there, and the way to take the job over. */
function FromBigin({ job, onHere }: { job: Job; onHere: (job: Job) => void }) {
  const [error, setError] = useState<string | null>(null);
  async function workHere() {
    if (!confirm(`Work on ${jobRef(job.number)} here from now on? What changes in Bigin after this no longer reaches it, and you can't undo this.`)) return;
    try {
      onHere(await api<Job>("POST", `/jobs/${job.id}/work-here`));
      say("You work on this job here now");
    } catch (err) {
      setError(explain(err, "That didn't work."));
    }
  }
  return (
    <section className="next stack">
      <h2>This job comes from Bigin</h2>
      <p>In Bigin it's in "{job.bigin!.stage}". Change it there, and it shows here within 30 minutes.</p>
      <div className="row fit"><button className="secondary" onClick={workHere}>Work on this job here</button></div>
      <ErrorText>{error}</ErrorText>
    </section>
  );
}

/** Which form is open: closing after the check, closing early, the client said no, or any move by hand. */
type MoveKind = "checked" | "early" | "declined" | "hand";
type Save = (path: "step" | "transition", body: { step?: string; to?: string; reason?: string; note?: string }) => Promise<void>;

/** What happens to the Job now, and moving it by hand. */
function NextStep({ job, error, onSave }: { job: Job; error: string | null; onSave: Save }) {
  const [form, setForm] = useState<MoveKind | null>(null);
  const step = (name: string, label: string, main = false) => <button className={main ? "" : "secondary"} onClick={() => onSave("step", { step: name })}>{label}</button>;
  const inWorkshop = job.labels.includes("In the workshop");
  const close = <button className="secondary" onClick={() => setForm("early")}>Close the job…</button>;
  const box: Record<string, [string, ReactNode]> = {
    "To book": job.labels.includes("Waiting for fee")
      ? ["The client pays, so the visit waits for the fee in Zoho Books.", <>{step("feePaid", "Fee is paid", true)}{close}</>]
      : ["This job can be put on a day. Book the visit below.", close],
    "In progress": inWorkshop
      ? ["The appliance is in the workshop.", <>{step("workshopDone", "Repaired, book the return", true)}{step("quoteSent", "Quote is sent")}{close}</>]
      : ["It moves on when the technician saves the visit report.", <>{step("takenToWorkshop", "Taken to the workshop")}{close}</>],
    "To check": job.partsNeeded
      ? ["The technician needs parts. Send a quote, or order them below if nobody has to agree first.", <>{step("quoteSent", "Quote is sent", true)}{close}</>]
      : ["Read the report and look at the photos.", <><button onClick={() => setForm("checked")}>{joinsClaim(job) ? "Checked, to submit to SMEG" : "Checked, close the job"}</button>{step("quoteSent", "Quote is sent")}{!inWorkshop && step("takenToWorkshop", "Taken to the workshop")}</>],
    "Waiting for approval": ["The quote is with the client or the partner.", <>{step("approved", "They said yes", true)}<button className="secondary" onClick={() => setForm("declined")}>They said no…</button></>],
    "Waiting for parts": ["It moves on when the last part arrives.", <>{inWorkshop && step("workshopDone", "Appliance is back with the client")}{close}</>],
    "To submit to SMEG": ["Checked, and waiting for the monthly claim.", step("claimed", "In the claim, close it", true)],
    Closed: [`${job.closingReason ?? "Closed"}${job.closedOn ? `, closed ${dayLabel(job.closedOn)}` : ""}.`, null],
  };
  const [words, buttons] = box[job.status] ?? ["", null];
  return (
    <section className="next stack">
      <h2>Next step</h2>
      <p>{words}</p>
      {form === null ? (
        <>
          {buttons && <div className="row fit">{buttons}</div>}
          <button className="link" onClick={() => setForm("hand")}>{isOpen(job.status) ? "Move by hand" : "Open it again"}</button>
        </>
      ) : (
        <MoveForm
          job={job}
          kind={form}
          onCancel={() => setForm(null)}
          onConfirm={(to, reason, note) => (form === "checked" ? onSave("step", { step: "checked", reason, note }) : onSave("transition", { to, reason, note }))}
        />
      )}
      <ErrorText>{error}</ErrorText>
    </section>
  );
}

function MoveForm({ job, kind, onCancel, onConfirm }: { job: Job; kind: MoveKind; onCancel: () => void; onConfirm: (to: string, reason: string | undefined, note: string) => void }) {
  const others = JOB_STATUSES.filter((s) => s !== job.status);
  const [to, setTo] = useState<string>(kind === "hand" ? others[0]! : "Closed");
  const [reason, setReason] = useState<string>(kind === "declined" ? "Client declined" : (job.closingReason ?? "Repaired"));
  const [note, setNote] = useState("");
  const closing = to === "Closed";
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); onConfirm(to, closing ? reason : undefined, note); }}>
      {kind === "hand" && (
        <label>
          Move to
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            {others.map((s) => <option key={s}>{s}</option>)}
          </select>
        </label>
      )}
      {closing && (
        <label>
          Reason
          <select value={reason} onChange={(e) => setReason(e.target.value)}>
            {CLOSING_REASONS.map((r) => <option key={r}>{r}</option>)}
          </select>
        </label>
      )}
      {closing && job.labels.includes("In the workshop") && <p className="note">The appliance is still marked as in the workshop. Close this only once it's back with the client.</p>}
      <label>
        Note (optional)
        <input value={note} onChange={(e) => setNote(e.target.value)} />
      </label>
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Back</button>
        <button>{kind === "hand" && !closing ? "Move the job" : joinsClaim(job) && kind === "checked" ? "To submit to SMEG" : "Close the job"}</button>
      </div>
    </form>
  );
}

/** The filters above the list. In the address as ?status=, so that Back and a shared link keep them. */
const FILTERS: { key: string | null; label: string; query: string }[] = [
  { key: null, label: "Open", query: "?open=true" },
  ...JOB_STATUSES.map((s) => ({ key: s, label: s, query: `?status=${encodeURIComponent(s)}` })),
  { key: "all", label: "All", query: "" },
];

export function JobList() {
  const wanted = useAddress().query.get("status");
  const filter = FILTERS.find((f) => f.key === wanted) ?? FILTERS[0]!;
  const { data: jobs, waiting } = useLoad<JobSummary[]>(`/jobs${filter.query}`, "Couldn't load the jobs.");
  return (
    <Page title="Jobs" action={<Link className="button" to="/jobs/new">New job</Link>}>
      <div className="chips scroll" role="group" aria-label="Show jobs that are">
        {FILTERS.map((f) => (
          <button key={f.label} aria-pressed={f === filter} onClick={() => setQuery({ status: f.key })}>{f.label}</button>
        ))}
      </div>
      {!jobs ? (
        waiting
      ) : jobs.length === 0 ? (
        <p className="muted">{filter.key === null ? "No open jobs." : "No jobs here."}</p>
      ) : (
        <ul className="list">
          {jobs.map((j) => (
            <li key={j.id}>
              <Link className="item" to={`/jobs/${jobRef(j.number)}`}>
                <strong>{jobRef(j.number)} {j.customerName}</strong>
                <span className="pills">
                  <StatusPill status={j.status} />
                  {j.labels.map((l) => <Pill key={l} tone="warn">{l}</Pill>)}
                  {j.partsNeeded && <Pill tone="warn">Parts needed</Pill>}
                </span>
                <span>{[j.applianceType, j.serviceSuburb].filter(Boolean).join(", ")}</span>
                <span className="muted small">{j.warranty ? "Warranty. " : ""}{j.reportedFault}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

/** The jobs of one contact, on the contact's page. */
export function ContactJobs({ contactId }: { contactId: string }) {
  const { data: jobs, waiting } = useLoad<ContactJob[]>(`/contacts/${contactId}/jobs`, "Couldn't load the jobs.");
  if (!jobs) return waiting;
  if (jobs.length === 0) return <p className="muted">No jobs yet.</p>;
  return (
    <ul className="list">
      {jobs.map((j) => (
        <li key={j.id}>
          <Link className="item" to={`/jobs/${jobRef(j.number)}`}>
            <strong>{jobRef(j.number)} {j.applianceType}</strong>
            <span className="pills"><StatusPill status={j.status} /></span>
            <span className="muted small">{j.reportedFault}{j.roles.includes("Customer") ? "" : " (billing contact)"}</span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
