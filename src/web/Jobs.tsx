import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { FEATURES } from "../domain/features";
import { CLOSING_REASONS, isOpen, JOB_STATUSES, type JobStatus } from "../domain/job-lifecycle";
import { displayPhone, isPhone } from "../domain/phone";
import { jobRef } from "../domain/job-number";
import { api } from "./api";
import { type Contact } from "./Contacts";
import { ApplianceForm, ERRORS, PeopleForm, PicklistSelect, ContactPicker, ProblemForm, useLists } from "./JobEdit";
import { SuggestedMessage, type JobMessages } from "./Message";
import { JobPartsSection } from "./Parts";
import { Link, navigate, setQuery, useAddress } from "./router";
import { JobVisits, type Visit } from "./Schedule";
import { km } from "./Travel";
import { applianceName, ErrorText, explain, Page, Pill, PrivateNumberNote, say, StatusPill, useLoad } from "./ui";
import { WarrantySection } from "./Warranty";

export interface Partner {
  id: string;
  name: string;
  /** The jobs of this partner ask for a photo of the signed release form. */
  showsReleaseForm: boolean;
  /** Finished warranty jobs of this partner wait for the monthly claim. */
  joinsSmegClaim: boolean;
}

interface JobContact {
  id: string;
  name: string;
  phone: string | null;
  company: string | null;
}

export interface Job {
  id: string;
  number: number;
  status: string;
  customer: JobContact;
  payer: JobContact;
  partner: Partner | null;
  serviceAddress: { line: string; suburb: string };
  gateCode: string | null;
  partnerReference: string | null;
  payerReference: string | null;
  warranty: boolean;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  labels: string[];
  /** What happens next, in one line. */
  next: string;
  feeBeforeVisit: boolean;
  feePaidAt: number | null;
  closingReason: string | null;
  closedOn: string | null;
  partsNeeded: boolean;
  /** Why the office should look at a report that came in late. */
  lookAt: string | null;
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
  next: string;
  customerName: string;
  appliance: { type: string; brand: string | null };
  /** The suburb, or the street when there is none. */
  place: string;
  partner: string | null;
  partnerReference: string | null;
}
interface JobPageOfList {
  jobs: JobSummary[];
  page: number;
  pageSize: number;
  more: boolean;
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
  const { lists, partners, reload: loadLists, problem } = useLists();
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
      <PrivateNumberNote text={fault} />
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
          <ContactPicker label="Billing contact" find="Someone else pays? Find the owner or managing agent" chosen={payer} other={customer} onChange={setPayer} />
          <label>
            Billing contact's own number, such as a work order
            <input value={payerReference} onChange={(e) => setPayerReference(e.target.value)} />
          </label>
        </div>
      )}
      <ErrorText>{error ?? problem}</ErrorText>
      <div className="row">
        <button type="button" className="secondary" onClick={() => navigate(`/people/${customer.id}`, { replace: true })}>Cancel</button>
        <button disabled={busy}>{busy ? "Saving…" : "Save the job"}</button>
      </div>
    </form>
  );
}

/** One job, at /jobs/AR9010. `job` is that number, or the job's id. */
export function JobView({ job: address }: { job: string }) {
  const { data: job, setData: setJob, reload, waiting } = useLoad<Job>(`/jobs/${address}`, "Couldn't open this job.");
  if (!job) return <Page title={/^AR\d+$/i.test(address) ? address.toUpperCase() : "Job"} back={{ to: "/jobs", label: "Jobs" }}>{waiting}</Page>;
  return <JobPage job={job} setJob={setJob} reload={reload} />;
}

/** Goes to a section of the page, and tells a screen reader so. */
const goTo = (id: string) => {
  const section = document.getElementById(id);
  section?.scrollIntoView({ block: "start" });
  section?.focus({ preventScroll: true });
};

function JobPage({ job, setJob, reload }: { job: Job; setJob: (job: Job) => void; reload: () => Promise<void> }) {
  const [timeline, setTimeline] = useState<TimelineEntry[]>([]);
  const [error, setError] = useState<string | null>(null);
  /** Which part of the page is being changed, one at a time. */
  const [editing, setEditing] = useState<"problem" | "people" | "appliance" | null>(null);
  /** The visit form: for a new visit, or for the one with this id. */
  const [planning, setPlanning] = useState<"new" | { visit: string } | null>(null);
  const visits = useLoad<Visit[]>(`/jobs/${job.id}/visits`, "Couldn't load the visits.");
  const messages = useLoad<JobMessages>(`/jobs/${job.id}/messages`, "Couldn't load the messages.");
  const loadTimeline = () => api<TimelineEntry[]>("GET", `/jobs/${job.id}/timeline`).then(setTimeline, () => {});
  useEffect(() => void loadTimeline(), [job.id]);
  const load = () => {
    void reload();
    void loadTimeline();
    void messages.reload(); // The one that fits may be another one now.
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
    void messages.reload();
  }

  async function looked() {
    setError(null);
    try {
      setJob(await api<Job>("POST", `/jobs/${job!.id}/looked`));
    } catch (err) {
      setError(explain(err, "Couldn't save that."));
    }
  }

  const a = job.appliance;
  const open = isOpen(job.status) && !job.fromBigin;
  const form = {
    job,
    onCancel: () => setEditing(null),
    onSaved: (saved: Job) => {
      setJob(saved);
      setEditing(null);
      say("Saved");
      load(); // The history, and the km of the visits when the address is another one.
      void visits.reload();
    },
  };
  const edit = (part: "problem" | "people" | "appliance", label: string) => open && editing !== part && <button className="link" aria-label={label} onClick={() => setEditing(part)}>Edit</button>;
  const message = <SuggestedMessage job={jobRef(job.number)} status={job.status} suggested={messages.data?.suggested ?? null} />;
  const photos = (visits.data ?? []).flatMap((v) => v.closeOut?.photos ?? []);
  const plan = (what: "new" | { visit: string }) => {
    setPlanning(what);
    goTo("visits");
  };
  return (
    <Page
      title={jobRef(job.number)}
      sub={`${applianceName(a)}, ${job.customer.name}`}
      back={{ to: "/jobs", label: "Jobs" }}
      pills={
        <>
          <StatusPill status={job.status} />
          {job.labels.map((l) => <Pill key={l} tone="warn">{l}</Pill>)}
        </>
      }
    >
      <div className="slots">
        <PhotoSlot label="Rating plate photo" />
        {job.partner?.showsReleaseForm && <PhotoSlot label="Release form photo" />}
      </div>
      {job.lookAt && (
        <div className="note">
          <p><strong>Look at the report.</strong> {job.lookAt}</p>
          <button className="secondary" onClick={looked}>I've looked at it</button>
        </div>
      )}
      {job.fromBigin ? (
        <FromBigin job={job} message={message} onHere={(j) => { setJob(j); void loadTimeline(); }} />
      ) : (
        <NextStep key={`${job.status}-${job.labels.join()}`} job={job} visits={visits.data ?? []} message={message} error={error} onSave={save} onPlan={plan} />
      )}
      <div className="columns">
        <div>
          <section>
            <div className="head"><h2>The problem</h2>{edit("problem", "Edit the problem")}</div>
            {editing === "problem" ? (
              <ProblemForm {...form} />
            ) : (
              <>
                <p className="notes">{job.reportedFault}</p>
                {job.faultCategory && <p className="muted small">Fault category: {job.faultCategory}</p>}
              </>
            )}
          </section>
          {FEATURES.warranty && job.warranty && <WarrantySection key={`${job.id}-${job.status}`} jobId={job.id} onChanged={load} />}
          {job.bigin?.serviceReport && (
            <section>
              <h2>Service report from Bigin</h2>
              <p className="notes">{job.bigin.serviceReport}</p>
            </section>
          )}
          <JobVisits jobId={job.id} job={jobRef(job.number)} visits={visits} planning={planning} setPlanning={setPlanning} open={open} feeDue={job.labels.includes("Waiting for fee")} onChanged={load} />
          <JobPartsSection jobId={job.id} status={job.status} fromBigin={job.fromBigin} bigin={job.bigin?.parts ?? null} onChanged={load} />
          <section>
            <h2>Other photos</h2>
            {photos.length === 0 && <p className="muted">No photos yet.</p>}
            <div className="thumbs">
              {photos.map((ph) => (
                <div key={ph.id} className="thumb"><a href={`/api/photos/${ph.id}`} target="_blank" rel="noreferrer"><img src={`/api/photos/${ph.id}`} alt="From a visit" loading="lazy" /></a></div>
              ))}
            </div>
          </section>
        </div>
        <div>
          <section>
            <div className="head"><h2>People</h2>{edit("people", "Edit the people")}</div>
            {editing === "people" ? <PeopleForm {...form} /> : <People job={job} onSave={save} />}
          </section>
          <section>
            <div className="head"><h2>Appliance</h2>{edit("appliance", "Edit the appliance")}</div>
            {editing === "appliance" ? (
              <ApplianceForm {...form} />
            ) : (
              <dl>
                <dt>Type</dt><dd>{a.type}</dd>
                <dt>Make</dt><dd>{a.brand ?? "Not set"}</dd>
                <dt>Model</dt><dd>{a.model ?? "Not set"}</dd>
                <dt>Serial</dt><dd>{a.serialNumber ?? "Not set"}</dd>
                {a.purchaseDate && <><dt>Bought</dt><dd>{a.purchaseDate}</dd></>}
              </dl>
            )}
            {job.bigin?.note && <p className="notes muted small">{job.bigin.note}</p>}
          </section>
          {/* It fills up with #54. */}
          <section>
            <h2>Zoho Books</h2>
            <p className="muted">Nothing linked yet.</p>
          </section>
          <section>
            <h2>Messages</h2>
            {messages.waiting}
            {messages.data?.opened.length === 0 && <p className="muted">None yet.</p>}
            <ul className="list">
              {messages.data?.opened.map((m) => (
                <li key={m.id}>
                  <div>
                    <strong>{m.label}</strong>
                    <div className="muted small">Opened in WhatsApp for {m.to}, {displayPhone(m.phone)}, by {m.by}, {when(m.at)}</div>
                    <details className="small-print"><summary>Read it</summary><p className="notes">{m.text}</p></details>
                  </div>
                </li>
              ))}
            </ul>
            <p><Link className="big-link" to={`/jobs/${jobRef(job.number)}/message`}>Write a message</Link></p>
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
                <div className="notes">{e.note}</div>
              )}
            </li>
          ))}
        </ol>
      </details>
    </Page>
  );
}

/** The place of a photo that has to be found quickly. Empty until photos have a kind (#48). */
const PhotoSlot = ({ label }: { label: string }) => (
  <div className="slot">
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true"><path d="M3 8h4l2-3h6l2 3h4v11H3z" /><circle cx="12" cy="13" r="3.5" /></svg>
    <span>{label}<br />None yet</span>
  </div>
);

const Phone = ({ phone }: { phone: string | null }) =>
  phone === null ? null : isPhone(phone) ? <><br /><a href={`tel:${phone}`}>{displayPhone(phone)}</a></> : <><br />{phone} <Pill tone="warn">Check this number</Pill></>;

function People({ job, onSave }: { job: Job; onSave: Save }) {
  const { customer, payer } = job;
  return (
    <dl>
      <dt>At the address</dt>
      <dd><Link to={`/people/${customer.id}`}>{customer.name}</Link><Phone phone={customer.phone} /></dd>
      <dt>Address</dt>
      <dd>{[job.serviceAddress.line, job.serviceAddress.suburb].filter(Boolean).join(", ") || "Not set"}</dd>
      {job.gateCode && (
        <>
          <dt>Gate code</dt>
          <dd>{job.gateCode}<br /><span className="muted small">Wiped when the job closes</span></dd>
        </>
      )}
      {FEATURES.travelKm && (
        <>
          <dt>Travel</dt>
          <dd>{km(job.travel.totalKm)} for all visits {job.travel.visitsMissingKm > 0 && <Pill tone="warn">{job.travel.visitsMissingKm} missing km</Pill>}</dd>
        </>
      )}
      <dt>Billing contact</dt>
      <dd>
        <Link to={`/people/${payer.id}`}>{payer.name}</Link>{payer.company && `, ${payer.company}`}
        {payer.id !== customer.id && <Phone phone={payer.phone} />}
        {job.payerReference && <><br /><span className="muted small">Their number {job.payerReference}</span></>}
      </dd>
      <dt>Partner</dt>
      <dd>{job.partner?.name ?? "None, came direct"}{job.partnerReference && <><br />{job.partnerReference}</>}</dd>
      <dt>Assessment fee</dt>
      <dd>
        {!job.feeBeforeVisit ? (job.warranty ? "None, warranty job" : job.partner ? "None, partner job" : "None before the visit") : job.feePaidAt ? "Paid" : "Client pays before the visit, not paid yet"}
        {job.feeBeforeVisit && job.feePaidAt && isOpen(job.status) && !job.fromBigin && <> <button className="link inline small" onClick={() => onSave("step", { step: "feeNotPaid" })}>Not paid after all</button></>}
      </dd>
    </dl>
  );
}

/** A job that is still worked on in Bigin: what it says there, and the way to take the job over. */
function FromBigin({ job, message, onHere }: { job: Job; message: ReactNode; onHere: (job: Job) => void }) {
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
      <div className="row fit">{message}<button className="secondary" onClick={workHere}>Work on this job here</button></div>
      <ErrorText>{error}</ErrorText>
    </section>
  );
}

/** Which form is open: closing after the check, closing early, the client said no, or any move by hand. */
type MoveKind = "checked" | "early" | "declined" | "hand";
type Save = (path: "step" | "transition", body: { step?: string; to?: string; reason?: string; note?: string }) => Promise<void>;

/** What happens to the Job now, and moving it by hand. */
function NextStep({ job, visits, message, error, onSave, onPlan }: { job: Job; visits: Visit[]; message: ReactNode; error: string | null; onSave: Save; onPlan: (what: "new" | { visit: string }) => void }) {
  const [form, setForm] = useState<MoveKind | null>(null);
  const step = (name: string, label: string, main = false) => <button className={main ? "" : "secondary"} onClick={() => onSave("step", { step: name })}>{label}</button>;
  const inWorkshop = job.labels.includes("In the workshop");
  const close = <button className="secondary" onClick={() => setForm("early")}>Close the job…</button>;
  const plan = <button onClick={() => onPlan("new")}>Plan the visit</button>;
  const planned = visits.find((v) => v.status === "Planned");
  const next = `${job.next}.`;
  const box: Record<string, [string, ReactNode]> = {
    "To book": job.labels.includes("Waiting for fee")
      ? ["The client pays, so the visit waits for the fee in Zoho Books.", <>{step("feePaid", "Fee is paid", true)}{close}</>]
      : [next, <>{plan}{close}</>],
    "In progress": inWorkshop
      ? [next, <>{step("workshopDone", "Repaired, book the return", true)}{step("quoteSent", "Quote is sent")}{close}</>]
      : [next, <>{planned ? <button className="secondary" onClick={() => onPlan({ visit: planned.id })}>Change the day</button> : plan}{step("takenToWorkshop", "Taken to the workshop")}{close}</>],
    "To check": job.partsNeeded
      ? ["Read the report. The technician needs parts, so send a quote, or order them if nobody has to agree first.", <>{step("quoteSent", "Quote is sent", true)}{close}</>]
      : ["Read the report and look at the photos.", <><button onClick={() => setForm("checked")}>{joinsClaim(job) ? "Checked, to submit to SMEG" : "Checked, close the job"}</button>{step("quoteSent", "Quote is sent")}{!inWorkshop && step("takenToWorkshop", "Taken to the workshop")}</>],
    "Waiting for approval": [next, <>{step("approved", "They said yes", true)}<button className="secondary" onClick={() => setForm("declined")}>They said no…</button></>],
    "Waiting for parts": [next, <><button onClick={() => goTo("parts")}>See the parts</button>{inWorkshop && step("workshopDone", "Appliance is back with the client")}{close}</>],
    "To submit to SMEG": ["Checked, and waiting for the monthly claim.", step("claimed", "In the claim, close it", true)],
    Closed: [next, null],
  };
  const [words, buttons] = box[job.status] ?? ["", null];
  return (
    <section className="next stack">
      <h2>Next step</h2>
      <p>{words}</p>
      {form === null ? (
        <>
          <div className="row fit">{buttons}{message}</div>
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
      <PrivateNumberNote text={note} />
      <div className="row">
        <button type="button" className="secondary" onClick={onCancel}>Back</button>
        <button>{kind === "hand" && !closing ? "Move the job" : joinsClaim(job) && kind === "checked" ? "To submit to SMEG" : "Close the job"}</button>
      </div>
    </form>
  );
}

/** The filters above the list. In the address as ?status=, so that Back and a shared link keep them. */
const FILTERS: { key: JobStatus | "all" | null; label: string }[] = [
  { key: null, label: "Open" },
  ...JOB_STATUSES.map((s) => ({ key: s, label: s })),
  { key: "all", label: "All" },
];

/** The jobs, newest first, a page at a time. The filter and the page are in the address, and what is searched for isn't (see router.tsx). */
export function JobList() {
  const { query, find: search } = useAddress();
  const filter = FILTERS.find((f) => f.key === query.get("status")) ?? FILTERS[0]!;
  const page = Math.max(1, Number(query.get("page")) || 1);
  const wanted = new URLSearchParams({
    ...(filter.key === null ? { open: "true" } : filter.key !== "all" && { status: filter.key }),
    ...(search && { q: search }),
    ...(page > 1 && { page: String(page) }),
  });
  const { data, waiting, old } = useLoad<JobPageOfList>(`/jobs?${wanted}`, "Couldn't load the jobs.", true);
  const { data: counts } = useLoad<Record<JobStatus, number>>("/jobs/counts");
  const [typed, setTyped] = useState(search);

  // The search follows what is typed, and what is typed follows the search when Back or a tab changes that.
  const sent = useRef(search);
  useEffect(() => {
    if (search !== sent.current) setTyped((sent.current = search));
  }, [search]);
  useEffect(() => {
    const q = typed.trim();
    if (q === sent.current) return;
    const t = setTimeout(() => setQuery({ page: null }, (sent.current = q)), 250);
    return () => clearTimeout(t);
  }, [typed]);

  const turn = (to: number) => {
    setQuery({ page: to > 1 ? String(to) : null });
    window.scrollTo(0, 0);
  };
  const count = (key: JobStatus | "all" | null) => counts && key !== "all" && ` ${key ? counts[key] : JOB_STATUSES.filter(isOpen).reduce((sum, s) => sum + counts[s], 0)}`;
  return (
    <Page title="Jobs" action={<Link className="button" to="/jobs/new">New job</Link>}>
      <label>
        Search
        <input type="search" value={typed} onChange={(e) => setTyped(e.target.value)} placeholder="Name, AR number, phone, suburb" />
      </label>
      <div className="chips scroll" role="group" aria-label="Show jobs that are">
        {FILTERS.map((f) => (
          <button key={f.label} aria-pressed={f === filter} onClick={() => setQuery({ status: f.key, page: null })}>{f.label}{count(f.key)}</button>
        ))}
      </div>
      {!data ? (
        waiting
      ) : (
        <div className="stack" aria-busy={old}>
          {data.jobs.length === 0 && (
            <div role="status">
              <p className="muted">{search ? "No jobs match. Try another word." : page > 1 ? "There are no more jobs." : filter.key === null ? "No open jobs." : "No jobs here."}</p>
              {search && filter.key !== "all" && <button className="link" onClick={() => setQuery({ status: "all", page: null })}>Search all jobs, closed ones too</button>}
            </div>
          )}
          <ul className="list">
            {data.jobs.map((j) => (
              <li key={j.id}>
                <Link className="item" to={`/jobs/${jobRef(j.number)}`}>
                  <strong>{jobRef(j.number)} {j.customerName}</strong>
                  <span className="pills">
                    <StatusPill status={j.status} />
                    {j.labels.map((l) => <Pill key={l} tone="warn">{l}</Pill>)}
                  </span>
                  <span>{[applianceName(j.appliance), j.place].filter(Boolean).join(", ")}</span>
                  <span className="muted small">{j.partner && `${[j.partner, j.partnerReference].filter(Boolean).join(" ")}. `}{j.next}</span>
                </Link>
              </li>
            ))}
          </ul>
          {(data.page > 1 || data.more) && (
            <nav className="pager" aria-label="Pages">
              <button className="secondary" disabled={data.page === 1} onClick={() => turn(data.page - 1)}>Newer</button>
              <span className="muted small">{data.jobs.length > 0 && `${(data.page - 1) * data.pageSize + 1} to ${(data.page - 1) * data.pageSize + data.jobs.length}`}</span>
              <button className="secondary" disabled={!data.more} onClick={() => turn(data.page + 1)}>Older</button>
            </nav>
          )}
        </div>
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
