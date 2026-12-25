import { useEffect, useState } from "react";
import { FEATURES } from "../domain/features";
import { km, parseKmInput } from "./Travel";
import { jobRef } from "../domain/job-number";
import { PhoneLine } from "./Contacts";
import { api } from "./api";
import { ItemSearch } from "./ItemSearch";
import { Link, navigate, setQuery, useAddress } from "./router";
import { dayLabel, todayInCapeTown } from "./Schedule";
import { applianceName, ErrorText, explain, Page, Pill, PrivateNumberNote, say, StatusPill, useLoad } from "./ui";

interface Person {
  name: string;
  phones: string[];
}
interface Address {
  line: string;
  suburb: string;
}
interface Stop {
  id: string;
  status: "Planned" | "Done";
  /** The visit is still written up in Bigin. */
  fromBigin: boolean;
  isReturn: boolean;
  jobNumber: number;
  customer: Person;
  partner: string | null;
  address: Address;
  gateCode: string | null;
  appliance: { type: string; brand: string | null };
  reportedFault: string;
  takeAlong: Part[];
}
/** What the report of a visit starts with. */
interface VisitToReport {
  id: string;
  date: string;
  status: string;
  fromBigin: boolean;
  jobNumber: number;
  customerName: string;
  appliance: { type: string; brand: string | null };
  faultCategory: string | null;
  travel: { roundTripKm: number | null; source: "calculated" | "office" | "technician" | null };
}
interface JobHistory {
  number: number;
  status: string;
  fromBigin: boolean;
  customer: Person;
  /** Null when the person at the address gets the bill too. */
  billing: Person | null;
  partner: string | null;
  address: Address;
  gateCode: string | null;
  appliance: { type: string; brand: string | null; model: string | null; serialNumber: string | null; purchaseDate: string | null };
  reportedFault: string;
  faultCategory: string | null;
  parts: (Part & { state: "To order" | "Ordered" | "Here" | "Fitted"; expectedDate: string | null })[];
  visits: { id: string; date: string; status: "Planned" | "Done"; technicianName: string; mine: boolean; workNotes: string | null; partsUsed: Part[]; partsNeeded: Part[]; photos: { id: string }[] }[];
}
interface Part {
  partNumber: string;
  description: string;
  quantity: number;
  /** Set when picked from the Zoho Books item list. */
  itemId?: string;
}

const addDays = (iso: string, n: number) => {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};

/** Opens the phone's own map app, with the way there. */
function MapLink({ address }: { address: Address }) {
  const text = [address.line, address.suburb].filter(Boolean).join(", ");
  return <a className="big-link" href={`https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(text)}`} target="_blank" rel="noreferrer">{text}</a>;
}
const Phones = ({ of }: { of: Person }) => <>{of.phones.length ? of.phones.map((p) => <PhoneLine key={p} phone={p} />) : <p>No number</p>}</>;
const InBigin = () => <p className="note">Write this visit up in Bigin for now. It shows here within 30 minutes.</p>;

/** What they can do with a visit of their own. */
function VisitButtons({ id, done, fromBigin }: { id: string; done: boolean; fromBigin: boolean }) {
  if (done) return <Link className="button secondary" to={`/visits/${id}/message`}>Message the client</Link>;
  return (
    <>
      {!fromBigin && <Link className="button" to={`/visits/${id}/finish`}>Start the visit</Link>}
      <Link className="button secondary" to={`/visits/${id}/message?kind=on-the-way`}>On my way</Link>
    </>
  );
}

/** A technician's own visits on one day, in the order the office set, at /my-day?day=2026-12-28. */
export function MyDay() {
  const today = todayInCapeTown();
  const asked = useAddress().query.get("day") ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? asked : today;
  const { data: stops, waiting } = useLoad<Stop[]>(`/my/visits?date=${date}`, "Couldn't load your visits.");
  const go = (day: string) => setQuery({ day: day === today ? null : day });

  return (
    <Page title="My day" sub={dayLabel(date)}>
      <div className="chips">
        <button aria-label="The day before" onClick={() => go(addDays(date, -1))}>‹</button>
        <button aria-pressed={date === today} onClick={() => go(today)}>Today</button>
        <button aria-label="The day after" onClick={() => go(addDays(date, 1))}>›</button>
      </div>
      {!stops ? (
        waiting
      ) : stops.length === 0 ? (
        <p className="muted">No visits {date === today ? "today" : "on this day"}.</p>
      ) : (
        stops.map((v, i) => (
          <section key={v.id} className="stack day-stop">
            <div className="day-stop-top">
              <h2>Stop {i + 1}</h2>
              <span className="pills">
                {v.status === "Done" ? <Pill tone="good">Done</Pill> : <Pill>{v.isReturn ? "Return visit" : "First visit"}</Pill>}
                {v.partner && <Pill tone="main">{v.partner}</Pill>}
              </span>
            </div>
            <div>
              <MapLink address={v.address} />
              <p>{applianceName(v.appliance)}. {v.reportedFault}</p>
              <p className="muted">{v.customer.name}</p>
              <Phones of={v.customer} />
              {v.gateCode && <p>Gate code <strong>{v.gateCode}</strong></p>}
            </div>
            {v.takeAlong.length > 0 && <p className="note good">Take along: {v.takeAlong.map(partText).join("; ")}</p>}
            {v.fromBigin && v.status === "Planned" && <InBigin />}
            <div className="row fit">
              <VisitButtons id={v.id} done={v.status === "Done"} fromBigin={v.fromBigin} />
              <Link className="button secondary" to={`/jobs/${jobRef(v.jobNumber)}`}>Job history</Link>
            </div>
          </section>
        ))
      )}
    </Page>
  );
}

interface MyJob {
  number: number;
  status: string;
  appliance: { type: string; brand: string | null };
  suburb: string;
  customerName: string;
  partner: string | null;
  lastVisit: string;
}

/** The jobs a technician has a visit on, at /my-jobs. */
export function MyJobs() {
  const { data: jobs, waiting } = useLoad<MyJob[]>("/my/jobs", "Couldn't load your jobs.");
  return (
    <Page title="My jobs" sub="The jobs you have a visit on">
      {!jobs ? (
        waiting
      ) : jobs.length === 0 ? (
        <p className="muted">No jobs yet.</p>
      ) : (
        <ul className="list">
          {jobs.map((j) => (
            <li key={j.number}>
              <Link className="item" to={`/jobs/${jobRef(j.number)}`}>
                <strong>{jobRef(j.number)} {j.customerName}</strong>
                <span className="pills"><StatusPill status={j.status} /></span>
                <span>{[applianceName(j.appliance), j.suburb].filter(Boolean).join(", ")}</span>
                <span className="muted small">{j.partner && `${j.partner}. `}Your last visit: {dayLabel(j.lastVisit)}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

const PART_TONE = { "To order": "warn", Ordered: "warn", Here: "good", Fitted: undefined } as const;

/** A job that the technician has a visit on, with everything that happened on it, at /jobs/AR9010. */
export function TechJob({ job }: { job: string }) {
  const { data: j, waiting } = useLoad<JobHistory>(`/my/jobs/${job}`, "Couldn't open this job.");
  const back = { to: "/my-day", label: "My day" };
  if (!j) return <Page title="Job" back={back}>{waiting}</Page>;

  const a = j.appliance;
  const planned = j.visits.filter((v) => v.mine && v.status === "Planned").at(-1);
  const visit = planned ?? j.visits.find((v) => v.mine);
  return (
    <Page title={jobRef(j.number)} sub={`${applianceName(a)}, ${j.customer.name}`} back={back} pills={<StatusPill status={j.status} />}>
      {visit && (
        <section className="next stack">
          <h2>{planned ? `Your visit, ${dayLabel(planned.date)}` : `Your last visit was ${dayLabel(visit.date)}`}</h2>
          {planned && j.fromBigin && <InBigin />}
          <div className="row fit"><VisitButtons id={visit.id} done={!planned} fromBigin={j.fromBigin} /></div>
        </section>
      )}
      <div className="columns">
        <div>
          <section>
            <h2>The problem</h2>
            <p className="notes">{j.reportedFault}</p>
            {j.faultCategory && <p className="muted small">Fault category: {j.faultCategory}</p>}
          </section>
          <section>
            <h2>Visits</h2>
            <ul className="list">
              {j.visits.map((v) => (
                <li key={v.id}>
                  <div>
                    <strong>{dayLabel(v.date)}</strong>
                    <div className="muted small">{v.technicianName}, {v.status.toLowerCase()}</div>
                    {v.workNotes && <p className="notes">{v.workNotes}</p>}
                    {v.partsUsed.length > 0 && <div className="small">Fitted: {v.partsUsed.map(partText).join("; ")}</div>}
                    {v.partsNeeded.length > 0 && <div className="small">Parts needed: {v.partsNeeded.map(partText).join("; ")}</div>}
                    {v.photos.length > 0 && <Thumbs ids={v.photos.map((x) => x.id)} />}
                  </div>
                </li>
              ))}
            </ul>
          </section>
          <section>
            <h2>Parts</h2>
            {j.parts.length === 0 ? (
              <p className="muted">No parts on this job.</p>
            ) : (
              <ul className="list">
                {j.parts.map((p, i) => (
                  <li key={i}>
                    <div>
                      {partText(p)} <Pill tone={PART_TONE[p.state]}>{p.state}</Pill>
                      {p.expectedDate && <div className="muted small">Expected {dayLabel(p.expectedDate)}</div>}
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </div>
        <div>
          <section>
            <h2>People</h2>
            <dl>
              <dt>At the address</dt>
              <dd>{j.customer.name}<Phones of={j.customer} /></dd>
              <dt>Address</dt>
              <dd><MapLink address={j.address} /></dd>
              {j.gateCode && <><dt>Gate code</dt><dd>{j.gateCode}<br /><span className="muted small">Wiped when the job closes</span></dd></>}
              {j.billing && <><dt>Billing contact</dt><dd>{j.billing.name}<Phones of={j.billing} /></dd></>}
              {j.partner && <><dt>Partner</dt><dd>{j.partner}</dd></>}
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
          </section>
        </div>
      </div>
    </Page>
  );
}

/** The report of one of the technician's own visits, at /visits/:id/finish. */
export function VisitReport({ id }: { id: string }) {
  const { data: v, waiting } = useLoad<VisitToReport>(`/my/visits/${id}`, "Couldn't open this visit.");
  if (!v) return <Page title="Visit report" back={{ to: "/my-day", label: "My day" }}>{waiting}</Page>;
  if (v.status === "Planned" && !v.fromBigin) return <CloseOutForm visit={v} />;
  return (
    <Page title="Visit report" back={{ to: `/jobs/${jobRef(v.jobNumber)}`, label: jobRef(v.jobNumber) }}>
      {v.fromBigin ? <InBigin /> : <p className="note good">This report is in, and the office can see it.</p>}
    </Page>
  );
}

const partText = (p: Part) => `${p.quantity} × ${p.partNumber} ${p.description}`;

function Thumbs({ ids, onRemove }: { ids: string[]; onRemove?: (id: string) => void }) {
  return (
    <div className="thumbs">
      {ids.map((id) => (
        <div key={id} className="thumb">
          <a href={`/api/photos/${id}`} target="_blank" rel="noreferrer">
            <img src={`/api/photos/${id}`} alt="Visit photo" loading="lazy" />
          </a>
          {onRemove && <button type="button" aria-label="Remove photo" onClick={() => onRemove(id)}>×</button>}
        </div>
      ))}
    </div>
  );
}

/** Shrinks a phone photo to at most 1600 px on the long side, as JPEG, before upload. */
async function compress(file: File): Promise<Blob> {
  const bitmap = await createImageBitmap(file);
  const scale = Math.min(1, 1600 / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext("2d")!.drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  bitmap.close();
  return new Promise((resolve, reject) => canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("compress failed"))), "image/jpeg", 0.8));
}

const emptyPart = (): Part => ({ partNumber: "", description: "", quantity: 1 });

function PartRows({ label, parts, onChange }: { label: string; parts: Part[]; onChange: (p: Part[]) => void }) {
  return (
    <fieldset className="stack">
      <legend>{label}</legend>
      {parts.map((p, i) =>
        p.itemId ? (
          <div key={i} className="part-row picked">
            <span className="part-picked">
              <strong>{p.partNumber}</strong> {p.description !== p.partNumber && p.description}
            </span>
            <input aria-label="Quantity" type="number" inputMode="numeric" min={1} value={p.quantity} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} />
            <button type="button" className="secondary" aria-label="Remove part" onClick={() => onChange(parts.filter((_, j) => j !== i))}>×</button>
          </div>
        ) : (
        <div key={i} className="part-row">
          <input aria-label="Part number" placeholder="Part number" value={p.partNumber} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, partNumber: e.target.value } : x)))} />
          <input aria-label="Description" placeholder="Description" value={p.description} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
          <input aria-label="Quantity" type="number" inputMode="numeric" min={1} value={p.quantity} onChange={(e) => onChange(parts.map((x, j) => (j === i ? { ...x, quantity: Number(e.target.value) } : x)))} />
          <button type="button" className="secondary" aria-label="Remove part" onClick={() => onChange(parts.filter((_, j) => j !== i))}>×</button>
        </div>
        ),
      )}
      {FEATURES.itemSearch && (
        <ItemSearch onPick={(item) => onChange([...parts, { itemId: item.itemId, partNumber: item.partNumber, description: item.description, quantity: 1 }])} />
      )}
      <button type="button" className="link" onClick={() => onChange([...parts, emptyPart()])}>{FEATURES.itemSearch ? "+ Type a part" : "+ Add a part"}</button>
    </fieldset>
  );
}

const CLOSE_ERRORS: Record<string, string> = {
  work_notes_required: "Write what you did (a line is enough).",
  invalid_part: "Each part needs a part number, a description and a quantity of 1 or more.",
  unknown_fault_category: "Choose a fault category from the list.",
  invalid_km: "Travel km must be a number from 0 to 2 000.",
};

function CloseOutForm({ visit }: { visit: VisitToReport }) {
  const [notes, setNotes] = useState("");
  const [category, setCategory] = useState(visit.faultCategory ?? "");
  const [categories, setCategories] = useState<string[]>([]);
  const [used, setUsed] = useState<Part[]>([]);
  const [needed, setNeeded] = useState<Part[]>([]);
  const [photos, setPhotos] = useState<string[]>([]);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Blank means "keep the km the app worked out"; a figure replaces it and is recorded as the Technician's.
  const [kmOverride, setKmOverride] = useState("");

  useEffect(() => {
    api<string[]>("GET", "/my/fault-categories").then(setCategories, () => {});
  }, []);

  async function addPhotos(files: FileList | null) {
    if (!files) return;
    setError(null);
    for (const file of Array.from(files)) {
      setUploading((n) => n + 1);
      try {
        const blob = await compress(file);
        const res = await fetch(`/api/my/visits/${visit.id}/photos`, { method: "POST", credentials: "same-origin", headers: { "content-type": "image/jpeg" }, body: blob });
        if (!res.ok) throw new Error(String(res.status));
        const { id } = (await res.json()) as { id: string };
        setPhotos((p) => [...p, id]);
      } catch {
        setError("A photo didn't upload. Check your signal, then add it again.");
      } finally {
        setUploading((n) => n - 1);
      }
    }
  }

  async function removePhoto(id: string) {
    await api("DELETE", `/my/visits/${visit.id}/photos/${id}`).catch(() => {});
    setPhotos((p) => p.filter((x) => x !== id));
  }

  async function save() {
    setError(null);
    const roundTripKm = kmOverride.trim() ? parseKmInput(kmOverride) : undefined;
    if (roundTripKm !== undefined && (!Number.isFinite(roundTripKm) || roundTripKm < 0 || roundTripKm > 2000)) return setError(CLOSE_ERRORS.invalid_km!);
    setBusy(true);
    try {
      await api("POST", `/my/visits/${visit.id}/close-out`, {
        workNotes: notes,
        faultCategory: category || null,
        partsUsed: used.filter((p) => p.partNumber || p.description),
        partsNeeded: needed.filter((p) => p.partNumber || p.description),
        roundTripKm,
      });
      say("Saved, the office can see it");
      navigate(visit.date === todayInCapeTown() ? "/my-day" : `/my-day?day=${visit.date}`, { replace: true });
    } catch (err) {
      setError(explain(err, "Couldn't save the visit. What you typed is still here.", CLOSE_ERRORS));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Page title="Visit report" sub={`${jobRef(visit.jobNumber)}, ${visit.appliance.type}, ${visit.customerName}`} back={{ to: `/jobs/${jobRef(visit.jobNumber)}`, label: jobRef(visit.jobNumber) }}>
      <div className="stack form">
      <label>
        What was wrong and what did you do?
        <textarea rows={4} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Say it in your own words" />
      </label>
      <PrivateNumberNote text={notes} />
      <label>
        Fault category
        <select value={category} onChange={(e) => setCategory(e.target.value)}>
          <option value="">—</option>
          {categories.map((c) => <option key={c}>{c}</option>)}
        </select>
      </label>
      <div className="stack">
        <h2>Photos</h2>
        <p className="muted small">Photograph the appliance, not the home or the people in it.</p>
        <Thumbs ids={photos} onRemove={removePhoto} />
        <label className="photo-button">
          {uploading > 0 ? `Uploading ${uploading}…` : "Take or add photos"}
          <input type="file" accept="image/*" capture="environment" multiple className="unseen" onChange={(e) => { addPhotos(e.target.files); e.target.value = ""; }} />
        </label>
      </div>
      <PartRows label="Parts fitted" parts={used} onChange={setUsed} />
      <PartRows label="Parts still needed to finish the repair" parts={needed} onChange={setNeeded} />
      {FEATURES.travelKm && (
        <label>
          Travel km (round trip)
          <input inputMode="decimal" value={kmOverride} onChange={(e) => setKmOverride(e.target.value)} placeholder={visit.travel.roundTripKm !== null ? String(visit.travel.roundTripKm) : "e.g. 34"} />
          <span className="muted small">
            {visit.travel.roundTripKm !== null
              ? `${km(visit.travel.roundTripKm)} ${visit.travel.source === "calculated" ? "worked out by the app" : "entered by hand"}. Only fill this in if you drove a different distance.`
              : "The app couldn't work out the km for this visit. Enter the round trip if you know it."}
          </span>
        </label>
      )}
      <ErrorText>{error}</ErrorText>
      <button className="big-button" disabled={busy || uploading > 0} onClick={save}>{busy ? "Saving…" : "Save the visit"}</button>
      </div>
    </Page>
  );
}
