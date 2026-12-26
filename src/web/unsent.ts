import { useEffect, useReducer, useRef } from "react";
import type { VisitResult } from "../domain/job-lifecycle";
import { api, ApiError, NO_CONNECTION } from "./api";

/**
 * The one thing that is kept on the phone (ADR 0003): what a Technician typed into a visit report, until the server has it.
 * It is kept with the ids of the Visit and of the person, so that somebody else who signs in on the phone doesn't see it,
 * and with no name, number or address of a client.
 */

export interface TypedPart {
  partNumber: string;
  description: string;
  /** Set when picked from the Zoho Books item list. */
  itemId?: string;
}

/** What the form for a report holds. */
export interface Filled {
  finished: boolean | null;
  why: VisitResult;
  workNotes: string;
  /** Left out until somebody changes them, so that the Job keeps what it has. */
  model?: string;
  serialNumber?: string;
  parts: TypedPart[];
  /** Typed, and not added to the list yet. */
  part: string;
  number: string;
  /** Orders that turned out to be the wrong part. */
  wrong: string[];
}
export const NOTHING_YET: Filled = { finished: null, why: "Parts needed", workNotes: "", parts: [], part: "", number: "", wrong: [] };

export interface Draft extends Filled {
  /** The report's own id, so that the server saves it once however often it is sent. */
  id: string;
  visit: string;
  /** The day that the Visit was on when it was last seen here. */
  date: string;
  /** "waiting": they tapped Save, and the server hasn't answered that it has it. "refused": the server wants something changed. */
  state: "typing" | "waiting" | "refused";
  /** Why it was refused, as the server's code. */
  problem?: string;
}

/** The parts of a filled-in form, with the one that was typed last. */
export const partsOf = (f: Filled): TypedPart[] => (f.part.trim() ? [...f.parts, { partNumber: f.number.trim(), description: f.part.trim() }] : f.parts);

/** A filled-in form as the server takes it. */
export const toReport = (f: Filled) => ({
  result: f.finished === null ? undefined : f.finished ? ("Finished" as const) : f.why,
  workNotes: f.workNotes,
  model: f.model,
  serialNumber: f.serialNumber,
  ...(!f.finished && f.why === "Parts needed" && { partsNeeded: partsOf(f), wrongParts: f.wrong }),
});

const PREFIX = "unsent-report";
const CHANGED = "drafts-changed";
const keyOf = (me: string, visit: string) => `${PREFIX}:${me}:${visit}`;

export function draftOf(me: string, visit: string): Draft | null {
  try {
    const kept = localStorage.getItem(keyOf(me, visit));
    return kept === null ? null : { ...NOTHING_YET, ...(JSON.parse(kept) as Draft) };
  } catch {
    return null;
  }
}

export function draftsOf(me: string): Draft[] {
  try {
    const mine = Object.keys(localStorage).filter((k) => k.startsWith(`${PREFIX}:${me}:`));
    return mine.map((k) => draftOf(me, k.split(":")[2]!)).filter((d) => d !== null).sort((a, b) => a.date.localeCompare(b.date));
  } catch {
    return [];
  }
}

/** False when the phone won't keep it, such as in a private window. */
export function keep(me: string, draft: Draft): boolean {
  try {
    localStorage.setItem(keyOf(me, draft.visit), JSON.stringify(draft));
    return true;
  } catch {
    return false;
  } finally {
    window.dispatchEvent(new Event(CHANGED));
  }
}

export function forget(me: string, visit: string) {
  try {
    localStorage.removeItem(keyOf(me, visit));
  } catch {
    // Then nothing was kept either.
  }
  window.dispatchEvent(new Event(CHANGED));
}

/** Somebody's unsent reports, kept up to date on the screen. */
export function useDrafts(me: string): Draft[] {
  const [, look] = useReducer((n: number) => n + 1, 0);
  useEffect(() => {
    window.addEventListener(CHANGED, look);
    window.addEventListener("storage", look); // another tab
    return () => {
      window.removeEventListener(CHANGED, look);
      window.removeEventListener("storage", look);
    };
  }, []);
  return draftsOf(me);
}

export interface Sent {
  /** The Visit that has the report. Another one when the office took theirs away meanwhile. */
  id: string;
  result: VisitResult;
}
/** Fired when the server has a report, with the Visit it was typed for. */
export const REPORT_SENT = "report-sent";
export type ReportSent = CustomEvent<Sent & { visit: string }>;

/** Sending it once more, as it is, may work. */
export const mayWorkLater = (err: unknown) => !(err instanceof ApiError) || err.code === NO_CONNECTION || err.code === "conflict" || err.status === 401 || err.status === 429 || err.status >= 500;

/** Calls `again` while something waits to be sent: when the connection is back, when the app is opened, and once a minute. */
export function useTryingAgain(waiting: boolean, again: () => void) {
  const latest = useRef(again);
  latest.current = again;
  useEffect(() => {
    if (!waiting) return;
    const go = () => { if (document.visibilityState === "visible") latest.current(); };
    const timer = setInterval(go, 60_000);
    window.addEventListener("online", go);
    document.addEventListener("visibilitychange", go);
    return () => {
      clearInterval(timer);
      window.removeEventListener("online", go);
      document.removeEventListener("visibilitychange", go);
    };
  }, [waiting]);
}

const sending = new Set<string>();

/** Sends a report that is kept here. It stays until the server has answered that it is saved. False when it is on its way already. */
export async function sendDraft(me: string, visit: string): Promise<boolean> {
  const draft = draftOf(me, visit);
  if (!draft || sending.has(draft.id)) return false;
  sending.add(draft.id);
  try {
    const sent = await api<Sent>("POST", `/my/visits/${visit}/close-out`, { id: draft.id, date: draft.date, ...toReport(draft) });
    // What was typed since is another report.
    if (draftOf(me, visit)?.id === draft.id) forget(me, visit);
    window.dispatchEvent(new CustomEvent(REPORT_SENT, { detail: { ...sent, visit } }));
    return true;
  } catch (err) {
    const now = draftOf(me, visit);
    if (now?.id === draft.id && !mayWorkLater(err)) keep(me, { ...now, state: "refused", problem: (err as ApiError).code });
    throw err;
  } finally {
    sending.delete(draft.id);
  }
}
