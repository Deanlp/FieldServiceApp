import type { VisitResult } from "../domain/job-lifecycle";
import { jobRef } from "../domain/job-number";
import { partText } from "../domain/part-text";
import { PhoneLine } from "./Contacts";
import { OtherPhotos, PhotoSlots, type Album, type Photo } from "./Photos";
import { Link, setQuery, useAddress } from "./router";
import { MyTodos } from "./Todos";
import { SeenBefore } from "./SeenBefore";
import { dayLabel, neededText, ResultPill, todayInCapeTown } from "./Schedule";
import { applianceName, Page, Pill, StatusPill, useLoad } from "./ui";
import { useDrafts } from "./unsent";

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
interface JobHistory {
  id: string;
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
  visits: { id: string; date: string; status: "Planned" | "Done"; technicianName: string; mine: boolean; result: VisitResult | null; workNotes: string | null; partsUsed: Part[]; partsNeeded: Part[] }[];
  photos: Photo[];
  showsReleaseForm: boolean;
}
interface Part {
  partNumber: string;
  description: string;
  quantity: number;
  /** Needed again, because the one that arrived was the wrong part. */
  wrong?: true;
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
export const InBigin = () => <p className="note">Write this visit up in Bigin for now. It shows here within 30 minutes.</p>;

/** What they can do with a visit of their own. */
function VisitButtons({ id, done, fromBigin, started }: { id: string; done: boolean; fromBigin: boolean; /** Part of the report is typed already. */ started: boolean }) {
  if (done) return <Link className="button secondary" to={`/visits/${id}/message`}>Message the client</Link>;
  return (
    <>
      {!fromBigin && <Link className="button" to={`/visits/${id}/finish`}>{started ? "Go on with the report" : "Start the visit"}</Link>}
      <Link className="button secondary" to={`/visits/${id}/message?kind=on-the-way`}>On my way</Link>
    </>
  );
}

/** A technician's own visits on one day, in the order the office set, at /my-day?day=2026-12-28. */
export function MyDay({ me }: { me: string }) {
  const today = todayInCapeTown();
  const asked = useAddress().query.get("day") ?? "";
  const date = /^\d{4}-\d{2}-\d{2}$/.test(asked) && !Number.isNaN(Date.parse(asked)) ? asked : today;
  const { data: stops, waiting } = useLoad<Stop[]>(`/my/visits?date=${date}`, "Couldn't load your visits.");
  const drafts = useDrafts(me).filter((d) => d.state === "typing");
  /** Started, and not on this screen any more: from another day, or the visit was moved, taken off or done meanwhile. */
  const elsewhere = stops ? drafts.filter((d) => !stops.some((v) => v.id === d.visit && v.status === "Planned")) : [];
  const go = (day: string) => setQuery({ day: day === today ? null : day });

  return (
    <Page title="My day" sub={dayLabel(date)}>
      <div className="chips">
        <button aria-label="The day before" onClick={() => go(addDays(date, -1))}>‹</button>
        <button aria-pressed={date === today} onClick={() => go(today)}>Today</button>
        <button aria-label="The day after" onClick={() => go(addDays(date, 1))}>›</button>
      </div>
      {elsewhere.map((d) => (
        <p key={d.visit} className="note">You started a report on {dayLabel(d.date)} that isn't saved. <Link to={`/visits/${d.visit}/finish`}>Go on with it</Link></p>
      ))}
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
              <VisitButtons id={v.id} done={v.status === "Done"} fromBigin={v.fromBigin} started={drafts.some((d) => d.visit === v.id)} />
              <Link className="button secondary" to={`/jobs/${jobRef(v.jobNumber)}`}>Job history</Link>
            </div>
          </section>
        ))
      )}
      {date === today && <MyTodos />}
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
  assigned: boolean;
  hasTodo: boolean;
  /** Null when they have no visit on it. */
  lastVisit: string | null;
}

/** The jobs a technician may open, at /my-jobs. */
export function MyJobs() {
  const { data: jobs, waiting } = useLoad<MyJob[]>("/my/jobs", "Couldn't load your jobs.");
  return (
    <Page title="My jobs" sub="Your visits, and what is assigned to you">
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
                <span className="pills"><StatusPill status={j.status} />{j.assigned && <Pill tone="main">Assigned to you</Pill>}</span>
                <span>{[applianceName(j.appliance), j.suburb].filter(Boolean).join(", ")}</span>
                <span className="muted small">{[j.partner, j.lastVisit ? `Your last visit: ${dayLabel(j.lastVisit)}` : j.hasTodo && "You have a to-do on this job"].filter(Boolean).join(". ")}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </Page>
  );
}

const PART_TONE = { "To order": "warn", Ordered: "warn", Here: "good", Fitted: undefined } as const;

/** A job that the technician may open, with everything that happened on it, at /jobs/AR9010. */
export function TechJob({ job, me }: { job: string; me: string }) {
  const { data: j, waiting, reload } = useLoad<JobHistory>(`/my/jobs/${job}`, "Couldn't open this job.");
  const drafts = useDrafts(me);
  const back = { to: "/my-day", label: "My day" };
  if (!j) return <Page title="Job" back={back}>{waiting}</Page>;

  const a = j.appliance;
  const planned = j.visits.filter((v) => v.mine && v.status === "Planned").at(-1);
  const visit = planned ?? j.visits.find((v) => v.mine);
  const album: Album = { photos: j.photos, showsReleaseForm: j.showsReleaseForm, to: { me, job: j.id, path: `/my/jobs/${j.id}/photos` }, canAdd: !j.fromBigin, office: false, onChanged: reload };
  return (
    <Page title={jobRef(j.number)} sub={`${applianceName(a)}, ${j.customer.name}`} back={back} pills={<StatusPill status={j.status} />}>
      <PhotoSlots album={album} />
      {visit && (
        <section className="next stack">
          <h2>{planned ? `Your visit, ${dayLabel(planned.date)}` : `Your last visit was ${dayLabel(visit.date)}`}</h2>
          {planned && j.fromBigin && <InBigin />}
          <div className="row fit"><VisitButtons id={visit.id} done={!planned} fromBigin={j.fromBigin} started={drafts.some((d) => d.visit === visit.id)} /></div>
        </section>
      )}
      <div className="columns">
        <div>
          <section>
            <h2>The problem</h2>
            <p className="notes">{j.reportedFault}</p>
            {j.faultCategory && <p className="muted small">Fault category: {j.faultCategory}</p>}
          </section>
          <SeenBefore mine serial={a.serialNumber} jobId={j.id} />
          <section>
            <h2>Visits</h2>
            <ul className="list">
              {j.visits.map((v) => (
                <li key={v.id}>
                  <div>
                    <strong>{dayLabel(v.date)}</strong> <ResultPill result={v.result} />
                    <div className="muted small">{v.technicianName}, {v.status.toLowerCase()}</div>
                    {v.workNotes && <p className="notes">{v.workNotes}</p>}
                    {v.partsUsed.length > 0 && <div className="small">Fitted: {v.partsUsed.map(partText).join("; ")}</div>}
                    {v.partsNeeded.length > 0 && <div className="small">Parts needed: {neededText(v.partsNeeded)}</div>}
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
          <section><h2>Other photos</h2><OtherPhotos album={album} /></section>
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
