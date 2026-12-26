import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { APP_NAME } from "../domain/app-name";
import type { JobStatus } from "../domain/job-lifecycle";
import { privateNumberIn } from "../domain/private-number";
import { api, ApiError, NO_CONNECTION } from "./api";
import { BackLink } from "./router";

/** The top of every screen: the way back, one heading, and what can be done here. */
export function Page({ title, tab = title, sub, back, pills, action, children }: {
  title: string;
  /** For the browser's tab and its history, where the title is somebody's name. */
  tab?: string;
  sub?: ReactNode;
  back?: { to: string; label: string };
  pills?: ReactNode;
  action?: ReactNode;
  children: ReactNode;
}) {
  useEffect(() => {
    document.title = `${tab} · ${APP_NAME}`;
  }, [tab]);
  return (
    <>
      {back && <BackLink to={back.to}>{back.label}</BackLink>}
      <header className="top">
        <div>
          <h1>{title}</h1>
          {sub && <p className="muted">{sub}</p>}
        </div>
        {pills && <div className="pills">{pills}</div>}
        {action}
      </header>
      {children}
    </>
  );
}

type Tone = "hot" | "warn" | "good" | "main" | "bad";
export const Pill = ({ tone, children }: { tone?: Tone; children: ReactNode }) => <span className={`tag${tone ? ` ${tone}` : ""}`}>{children}</span>;

/** Somebody in the office has to act on the first two. */
const TONES: Record<JobStatus, Tone> = {
  "To book": "hot",
  "To check": "hot",
  "In progress": "main",
  "Waiting for approval": "warn",
  "Waiting for parts": "warn",
  "To submit to SMEG": "warn",
  Closed: "good",
};
export const StatusPill = ({ status }: { status: string }) => <Pill tone={TONES[status as JobStatus]}>{status}</Pill>;

export const Loading = () => <p className="muted" role="status">Loading…</p>;

/** The one place for an error that keeps a screen from showing. */
export function Problem({ text, onRetry }: { text: string; onRetry?: () => void }) {
  return (
    <div className="note bad" role="alert">
      <p>{text}</p>
      {onRetry && <button className="secondary" onClick={onRetry}>Try again</button>}
    </div>
  );
}

/** Under every box for a sentence or more. It only warns, because a long number can be something else. */
export function PrivateNumberNote({ text }: { text: string }) {
  const found = privateNumberIn(text);
  return found && <p className="note" role="status">This looks like {found}. Take it out if it is one: the app never needs it.</p>;
}

/** The one place for an error under a form or a button. */
export const ErrorText = ({ children }: { children: string | null | undefined }) => (children ? <p className="error" role="alert">{children}</p> : null);

/**
 * What went wrong, in plain words that say what to do next.
 * `known` holds the errors this screen can explain. `what` opens the sentence for all others, such as "Couldn't save the job."
 */
export function explain(err: unknown, what: string, known: Record<string, string> = {}): string {
  if (!(err instanceof ApiError)) return `${what} Try again.`;
  if (known[err.code]) return known[err.code]!;
  if (err.code === NO_CONNECTION) return `${what} There is no connection. Check your signal or Wi-Fi, then try again.`;
  if (err.status === 403) return `${what} Your login isn't allowed to do this.`;
  if (err.status === 404) return `${what} It isn't there, or it isn't one of yours.`;
  if (err.status === 409) return `${what} Someone else may have changed it. Refresh the page and try again.`;
  return `${what} Try again. If it keeps happening, tell the owner.`;
}

/**
 * Reads something from the server for a screen, again when `path` changes.
 * With `keep`, what is on the screen stays until the new answer is there: for a list that is searched while typing.
 */
export function useLoad<T>(path: string, what = "Couldn't load this.", keep = false) {
  const [got, setGot] = useState<{ path: string; data: T } | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const wanted = useRef(path);
  wanted.current = path;
  const reload = useCallback(async () => {
    try {
      const data = await api<T>("GET", path);
      if (wanted.current !== path) return; // an answer for a screen that was left
      setProblem(null);
      setGot({ path, data });
    } catch (err) {
      if (wanted.current === path) setProblem(explain(err, what));
    }
  }, [path, what]);
  useEffect(() => {
    setProblem(null);
    void reload();
  }, [reload]);
  const data = got && (got.path === path || (keep && !problem)) ? got.data : null;
  const setData = useCallback((data: T) => setGot({ path, data }), [path]);
  /** What to show until there is data. An error after that belongs to the button that caused it. */
  const waiting = data !== null ? null : problem ? <Problem text={problem} onRetry={() => { setProblem(null); void reload(); }} /> : <Loading />;
  return { data, setData, reload, waiting, failed: problem !== null, old: got !== null && got.path !== path };
}

const SAID = "app-said";

/** A short confirmation at the bottom of the screen, such as "Saved". */
export const say = (text: string) => window.dispatchEvent(new CustomEvent(SAID, { detail: text }));

export function Toast() {
  const [text, setText] = useState("");
  const [on, setOn] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>;
    const show = (e: Event) => {
      setText((e as CustomEvent<string>).detail);
      setOn(true);
      clearTimeout(timer);
      timer = setTimeout(() => setOn(false), 3500);
    };
    window.addEventListener(SAID, show);
    return () => {
      clearTimeout(timer);
      window.removeEventListener(SAID, show);
    };
  }, []);
  return <div className={`toast${on ? " on" : ""}`} role="status">{on ? text : ""}</div>;
}

/** "SMEG Oven". A make that isn't on the list says nothing. */
export const applianceName = (a: { brand: string | null; type: string }) => [a.brand !== "Other" && a.brand, a.type].filter(Boolean).join(" ");
