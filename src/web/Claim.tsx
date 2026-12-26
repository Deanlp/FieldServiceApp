import { useState } from "react";
import { jobRef } from "../domain/job-number";
import { api } from "./api";
import { JobItem, type JobSummary } from "./Jobs";
import { ErrorText, explain, say } from "./ui";

/** The jobs in To submit to SMEG, which is the month's claim: download them, and close the ones that are in it. */
export function ClaimList({ jobs, onChanged }: { jobs: JobSummary[]; onChanged: () => Promise<void> }) {
  const [ticked, setTicked] = useState<string[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const mine = jobs.filter((j) => !j.fromBigin); // the others are closed in Bigin
  const chosen = mine.filter((j) => ticked.includes(j.id));
  const tick = (id: string, on: boolean) => setTicked(on ? [...ticked, id] : ticked.filter((t) => t !== id));

  /** One by one, so that a job that somebody else moved meanwhile doesn't keep the rest open. */
  async function close(which: JobSummary[]) {
    if (which.length > 1 && !confirm(`Close these ${which.length} jobs? Do this once all of them are in the claim.`)) return;
    setBusy(true);
    setError(null);
    const left: string[] = [];
    let why = "";
    for (const job of which) {
      try {
        await api("POST", `/jobs/${job.id}/step`, { step: "claimed" });
      } catch (err) {
        left.push(job.id);
        why ||= explain(err, `Couldn't close ${jobRef(job.number)}.`, { move_not_allowed: `${jobRef(job.number)} isn't waiting for the claim any more.` });
      }
    }
    const done = which.length - left.length;
    if (done > 0) say(done === 1 && which.length === 1 ? `${jobRef(which[0]!.number)} is in the claim and closed` : `${done} jobs are in the claim and closed`);
    if (left.length > 0) setError(left.length === 1 ? why : `${why} ${left.length} jobs are still open.`);
    setTicked(left);
    await onChanged();
    setBusy(false);
  }

  return (
    <div className="stack">
      {jobs.length > 0 && (
        <div className="row fit">
          <a className="button secondary" href="/api/jobs/claim.xlsx" download>Download the whole list for Excel</a>
          {mine.length > 1 && <button className="secondary" disabled={busy} onClick={() => setTicked(chosen.length === mine.length ? [] : mine.map((j) => j.id))}>{chosen.length === mine.length ? "Tick none" : `Tick all ${mine.length}`}</button>}
          {chosen.length > 0 && <button disabled={busy} onClick={() => close(chosen)}>{busy ? "Closing…" : `In the claim, close ${chosen.length === 1 ? "it" : `these ${chosen.length}`}`}</button>}
        </div>
      )}
      <ErrorText>{error}</ErrorText>
      <ul className="list">
        {jobs.map((j) => (
          <li key={j.id} className="claim">
            {!j.fromBigin && <label className="checkbox"><input type="checkbox" aria-label={`Tick ${jobRef(j.number)}`} disabled={busy} checked={ticked.includes(j.id)} onChange={(e) => tick(j.id, e.target.checked)} /></label>}
            <JobItem job={j} />
            {!j.fromBigin && <button className="secondary" disabled={busy} aria-label={`${jobRef(j.number)} is in the claim, close it`} onClick={() => close([j])}>In the claim, close it</button>}
          </li>
        ))}
      </ul>
    </div>
  );
}
