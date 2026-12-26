import { useEffect, useState } from "react";
import { dateInWords } from "../domain/day";
import { jobRef } from "../domain/job-number";
import { partText } from "../domain/part-text";
import { serialKey } from "../domain/serial-number";
import { api } from "./api";
import { Link } from "./router";
import { todayInCapeTown } from "./Schedule";
import { applianceName, StatusPill } from "./ui";

interface Earlier {
  number: number;
  status: string;
  day: string;
  appliance: { type: string; brand: string | null; model: string | null };
  problem: string;
  reports: { day: string; notes: string }[];
  fitted: { partNumber: string; description: string; quantity: number }[];
  /** Only the office gets it. */
  customerName?: string;
  mayOpen: boolean;
}

/** What a serial number is asked for with: by the office about any, and by a technician about a job of theirs. */
interface Ask {
  serial: string | null;
  jobId?: string;
  mine?: boolean;
}

/** Null while there is nothing to show, "failed" when it couldn't be looked up. */
function useSeenBefore({ serial, jobId, mine }: Ask, wait: number) {
  const key = serialKey(serial);
  const asked = `${key} ${jobId}`;
  const [got, setGot] = useState<{ asked: string; jobs: Earlier[] | "failed" } | null>(null);
  useEffect(() => {
    if (!key) return;
    let left = false;
    const timer = setTimeout(async () => {
      const jobs = await api<Earlier[]>("POST", mine ? `/my/jobs/${jobId}/seen-before` : "/jobs/seen-before", { serialNumber: serial, jobId }).catch(() => "failed" as const);
      if (!left) setGot({ asked, jobs });
    }, wait);
    return () => {
      left = true;
      clearTimeout(timer);
    };
  }, [asked, mine]);
  return key && got?.asked === asked ? got.jobs : null;
}

const count = (jobs: Earlier[]) => (jobs.length === 1 ? "one other job" : `${jobs.length === 10 ? "the last 10" : jobs.length} other jobs`);

/** The other jobs for the same serial number, on a job. Nothing when there are none. */
export function SeenBefore(ask: Ask) {
  const jobs = useSeenBefore(ask, 0);
  if (jobs === null || jobs.length === 0) return null;
  return (
    <section>
      <h2>Seen before</h2>
      {jobs === "failed" ? (
        <p className="muted">Couldn't look for other jobs with this serial number. Refresh the page to try again.</p>
      ) : (
        <>
          <p className="muted small">The same serial number is on {count(jobs)}.</p>
          <EarlierJobs jobs={jobs} />
        </>
      )}
    </section>
  );
}

/** The same under a serial number that somebody is typing, folded up, so that the form stays short. */
export function SeenBeforeTyped(ask: Ask) {
  const jobs = useSeenBefore(ask, 500);
  if (jobs === null || jobs === "failed" || jobs.length === 0) return null;
  return (
    <details className="card">
      <summary>Seen before, on {count(jobs)}</summary>
      <EarlierJobs jobs={jobs} apart />
    </details>
  );
}

/** `apart` opens a job in a new tab, because what is filled in here would be lost. */
function EarlierJobs({ jobs, apart }: { jobs: Earlier[]; apart?: boolean }) {
  const today = todayInCapeTown();
  const link = (j: Earlier) => {
    const ref = jobRef(j.number);
    if (!j.mayOpen) return ref;
    return apart ? <a href={`/jobs/${ref}`} target="_blank" rel="noreferrer">{ref}</a> : <Link to={`/jobs/${ref}`}>{ref}</Link>;
  };
  const leftOut = jobs.some((j) => [j.problem, ...j.reports.map((r) => r.notes)].some((text) => text.includes("[…]")));
  return (
    <>
      {leftOut && <p className="muted small">[…] stands for details of the client of that job.</p>}
      <ul className="list">
        {jobs.map((j) => (
          <li key={j.number}>
            <div>
              <strong>{link(j)}</strong>, {dateInWords(j.day, today)} <StatusPill status={j.status} />
              <div className="muted small">{[applianceName(j.appliance), j.appliance.model, j.customerName].filter(Boolean).join(", ")}</div>
              <p className="notes">{j.problem}</p>
              {j.reports.map((r, i) => <p key={i} className="notes small"><strong>{dateInWords(r.day, today)}:</strong> {r.notes}</p>)}
              {j.fitted.length > 0 && <div className="small">Fitted: {j.fitted.map(partText).join("; ")}</div>}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}
