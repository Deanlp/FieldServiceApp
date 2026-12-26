import { lazy, StrictMode, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { APP_NAME } from "../domain/app-name";
import { FEATURES } from "../domain/features";
import { api, ApiError, roleName, SESSION_ENDED, type User } from "./api";
import { BiginBackup } from "./BiginBackup";
import { BiginCopy } from "./BiginCopy";
import { BookLinks } from "./BookLinks";
import { ContactForm, ContactView, MergeContact, People } from "./Contacts";
import { JobList, JobView } from "./Jobs";
import { NewJob, NewJobFor } from "./NewJob";
import { MessageView } from "./Message";
import { Everything, OldRecords } from "./OldRecords";
import { PartsList } from "./Parts";
import { UnsentPhotos } from "./Photos";
import { Link, navigate, useAddress } from "./router";
import { Planner } from "./Schedule";
import { Settings } from "./Settings";
import { Setup } from "./Setup";
import { SignIn } from "./SignIn";
import { StatsView } from "./Stats";
import { MyDay, MyJobs, TechJob } from "./TechDay";
import { explain, Loading, Page, Problem, Toast } from "./ui";
import { Switch, SwitchJobs } from "./Switch";
import { TestRecords } from "./TestRecords";
import { TodosView } from "./Todos";
import { draftsOf, forget } from "./unsent";
import { throwAway, unsentPhotos } from "./unsent-photos";
import { Users } from "./Users";
import { OfficeReport, UnsentReports, VisitReport } from "./VisitReport";
import { WarrantyOverview } from "./Warranty";
import "./styles.css";

const openJob = (job: string) => navigate(`/jobs/${job}`);

/** An address with `:name` for the parts that differ, and the screen for it. */
type Screens = Record<string, (part: Record<string, string>, user: User) => ReactNode>;

const OFFICE: Screens = {
  "/jobs": () => <JobList />,
  "/jobs/new": () => <NewJob />,
  "/jobs/:job": ({ job }, user) => <JobView key={job} job={job!} me={user.id} />,
  "/jobs/:job/message": ({ job }) => <MessageView key={job} from={`/jobs/${job}`} />,
  "/jobs/:job/visits/:visit/report": ({ job, visit }) => <OfficeReport key={visit} job={job!} visit={visit!} />,
  "/planner": () => <Planner />,
  "/parts": () => <PartsList />,
  "/to-dos": (_, user) => <TodosView me={user.id} />,
  "/people": () => <People />,
  "/people/new": () => <ContactForm />,
  "/people/:contact": ({ contact }, user) => <ContactView key={contact} id={contact!} owner={user.isOwner} />,
  "/people/:contact/new-job": ({ contact }) => <NewJobFor key={contact} contactId={contact!} />,
  ...(FEATURES.warranty && { "/warranty": () => <Page title="SMEG warranty"><WarrantyOverview onOpenJob={openJob} /></Page> }),
  ...(FEATURES.biginSwitch && { "/switch/jobs": () => <SwitchJobs /> }),
  ...(FEATURES.stats && { "/stats": () => <Page title="Stats"><StatsView /></Page> }),
};
const OWNER: Screens = {
  ...OFFICE,
  "/settings": () => <Settings />,
  "/test-records": () => <TestRecords />,
  "/people/:contact/merge": ({ contact }) => <MergeContact key={contact} id={contact!} />,
  ...(FEATURES.biginCopy && { "/bigin-copy": () => <BiginCopy /> }),
  ...(FEATURES.biginBackup && { "/bigin-backup": () => <BiginBackup /> }),
  ...(FEATURES.biginSwitch && { "/switch": () => <Switch /> }),
  ...(FEATURES.booksLinks && { "/zoho-books": () => <BookLinks /> }),
  ...(FEATURES.oldRecords && { "/old-records": () => <OldRecords />, "/people/:contact/everything": ({ contact }) => <Everything key={contact} id={contact!} /> }),
  "/users": (_, user) => <Users me={user} />,
};
const TECHNICIAN: Screens = {
  "/my-day": (_, user) => <MyDay me={user.id} />,
  "/my-jobs": () => <MyJobs />,
  // The same address as in the office, so a link to a job works for both. A job that isn't theirs doesn't open.
  "/jobs/:job": ({ job }, user) => <TechJob key={job} job={job!} me={user.id} />,
  "/visits/:visit/finish": ({ visit }, user) => <VisitReport key={visit} id={visit!} me={user.id} />,
  "/visits/:visit/message": ({ visit }) => <MessageView key={visit} from={`/my/visits/${visit}`} />,
};

const ICONS = {
  jobs: <path d="M5 6h14M5 12h14M5 18h9" />,
  planner: <><rect x="4" y="5" width="16" height="15" rx="2" /><path d="M4 10h16M9 3v4M15 3v4" /></>,
  parts: <><circle cx="12" cy="12" r="3" /><path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M18 6l-2.5 2.5M8.5 15.5L6 18" /></>,
  todos: <path d="M4 7l1.5 1.5L8 6M4 13l1.5 1.5L8 12M4 19l1.5 1.5L8 18M12 7h8M12 13h8M12 19h8" />,
  people: <><circle cx="9" cy="8" r="3.5" /><path d="M3 20c0-4 3-6 6-6s6 2 6 6M16 5a3.5 3.5 0 010 6M18 14c2 .8 3 3 3 6" /></>,
  day: <><circle cx="12" cy="12" r="8" /><path d="M12 7v5l3 2" /></>,
};
type Tab = { to: string; label: string; icon: keyof typeof ICONS };
const OFFICE_TABS: Tab[] = [
  { to: "/jobs", label: "Jobs", icon: "jobs" },
  { to: "/planner", label: "Planner", icon: "planner" },
  { to: "/parts", label: "Parts", icon: "parts" },
  { to: "/to-dos", label: "To-dos", icon: "todos" },
  { to: "/people", label: "People", icon: "people" },
];
const TECHNICIAN_TABS: Tab[] = [
  { to: "/my-day", label: "My day", icon: "day" },
  { to: "/my-jobs", label: "My jobs", icon: "jobs" },
];
/** Parts of the app that are switched off for now (src/domain/features.ts) sit in the menu once they are on. */
const EXTRAS = [
  FEATURES.warranty && { to: "/warranty", label: "SMEG warranty" },
  FEATURES.stats && { to: "/stats", label: "Stats" },
  FEATURES.biginSwitch && { to: "/switch/jobs", label: "Open jobs before the switch" },
].filter((x) => x !== false);

const screensOf = (user: User) => (user.isOwner ? OWNER : user.role === "office" ? OFFICE : TECHNICIAN);
const homeOf = (user: User) => (user.role === "office" ? "/jobs" : "/my-day");

function screenAt(path: string, user: User): ReactNode {
  const parts = path.split("/");
  const screens = screensOf(user);
  if (screens[path]) return screens[path]({}, user); // "/jobs/new" comes before "/jobs/:job"
  for (const [pattern, screen] of Object.entries(screens)) {
    const names = pattern.split("/");
    if (names.length !== parts.length || !names.every((n, i) => n === parts[i] || (n.startsWith(":") && parts[i]))) continue;
    return screen(Object.fromEntries(names.flatMap((n, i) => (n.startsWith(":") ? [[n.slice(1), parts[i]!]] : []))), user);
  }
  return (
    <Page title="Nothing here">
      <p>This page doesn't exist, or your login can't open it.</p>
      <p><Link to={homeOf(user)}>Go to {user.role === "office" ? "the jobs" : "my day"}</Link></p>
    </Page>
  );
}

/** Who is signed in, the owner's screens, and signing out. */
function Menu({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    const escape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("focusin", away);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("focusin", away);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  const close = () => setOpen(false);
  return (
    <div className="menu" ref={box}>
      <button ref={button} className="secondary" aria-expanded={open} aria-controls="menu" onClick={() => setOpen(!open)}>Menu</button>
      {open && (
        <div id="menu" className="menu-list">
          <p className="small"><strong>{user.name}</strong><br /><span className="muted">{roleName(user)}</span></p>
          {user.role === "office" && EXTRAS.map((x) => <Link key={x.to} to={x.to} onClick={close}>{x.label}</Link>)}
          {user.isOwner && <Link to="/settings" onClick={close}>Settings</Link>}
          {user.isOwner && FEATURES.biginCopy && <Link to="/bigin-copy" onClick={close}>Copy from Bigin</Link>}
          {user.isOwner && FEATURES.biginBackup && <Link to="/bigin-backup" onClick={close}>Photos and backup of Bigin</Link>}
          {user.isOwner && FEATURES.biginSwitch && <Link to="/switch" onClick={close}>Switch from Bigin</Link>}
          {user.isOwner && FEATURES.booksLinks && <Link to="/zoho-books" onClick={close}>Numbers from Zoho Books</Link>}
          {user.isOwner && FEATURES.oldRecords && <Link to="/old-records" onClick={close}>Old records</Link>}
          {user.isOwner && <Link to="/users" onClick={close}>Users</Link>}
          <button className="link" onClick={onSignOut}>Sign out</button>
        </div>
      )}
    </div>
  );
}

function Shell({ user, onSignOut }: { user: User; onSignOut: () => void }) {
  const { path } = useAddress();
  const main = useRef<HTMLElement>(null);
  const first = useRef(true);
  useEffect(() => {
    if (path === "/" || path === "/setup") navigate(homeOf(user), { replace: true });
  }, [path, user]);
  // A new screen starts at the top, and a screen reader or the Tab key starts there too.
  useEffect(() => {
    if (first.current) return void (first.current = false);
    window.scrollTo(0, 0);
    main.current?.focus({ preventScroll: true });
  }, [path]);
  if (path === "/" || path === "/setup") return null;
  const tabs = user.role === "office" ? OFFICE_TABS : TECHNICIAN_TABS;
  return (
    <div className="app">
      <a className="skip" href="#main" onClick={(e) => { e.preventDefault(); main.current?.focus(); }}>Skip to the page</a>
      <div className="bar">
        <strong>{APP_NAME}</strong>
        <Menu user={user} onSignOut={onSignOut} />
      </div>
      <nav aria-label="Main">
        {tabs.map((t) => (
          <Link key={t.to} to={t.to} aria-current={path === t.to || path.startsWith(`${t.to}/`) || (t.to === "/my-day" && /^\/(visits|jobs)\//.test(path)) ? "page" : undefined}>
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{ICONS[t.icon]}</svg>
            {t.label}
          </Link>
        ))}
      </nav>
      <main id="main" ref={main} tabIndex={-1} className="stack">
        {user.role === "technician" && <UnsentReports me={user.id} />}
        <UnsentPhotos me={user.id} />
        {screenAt(path, user)}
      </main>
      <Toast />
    </div>
  );
}

function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [problem, setProblem] = useState<string | null>(null);
  const [ended, setEnded] = useState(false);
  const [codeSentTo, setCodeSentTo] = useState<string>();
  const { path } = useAddress();

  function start() {
    setProblem(null);
    api<User>("GET", "/me")
      .then(setUser)
      .catch((err) => (err instanceof ApiError && err.status === 401 ? setUser(null) : setProblem(explain(err, "Couldn't open the app."))));
  }
  useEffect(start, []);

  // Signed out from another device, or switched off: the server says so on the next request. Looking again
  // when the app comes back into view means that a phone that was put away doesn't keep showing clients.
  // The address stays, so that signing in again leads back to the same screen.
  const signedIn = Boolean(user);
  useEffect(() => {
    if (!signedIn) return;
    const end = () => { setEnded(true); setUser(null); };
    const look = () => { if (document.visibilityState === "visible") api("GET", "/me").catch(() => {}); };
    window.addEventListener(SESSION_ENDED, end);
    document.addEventListener("visibilitychange", look);
    return () => {
      window.removeEventListener(SESSION_ENDED, end);
      document.removeEventListener("visibilitychange", look);
    };
  }, [signedIn]);

  if (problem) return <main className="shell narrow stack"><h1>{APP_NAME}</h1><Problem text={problem} onRetry={start} /></main>;
  if (user === undefined) return <main className="shell"><Loading /></main>;
  if (user === null && path === "/setup")
    return <Setup onDone={(email) => { setCodeSentTo(email); navigate("/", { replace: true }); }} />;
  if (user === null)
    return (
      <SignIn
        codeSentTo={codeSentTo}
        notice={ended ? "You've been signed out. Sign in again to go on." : undefined}
        onSignedIn={(u) => { setEnded(false); setCodeSentTo(undefined); setUser(u); }}
      />
    );
  return (
    <Shell
      user={user}
      onSignOut={async () => {
        const unsent = draftsOf(user.id);
        const what = unsent.length === 1 ? "a visit report that isn't sent yet. Signing out deletes it" : `${unsent.length} visit reports that aren't sent yet. Signing out deletes them`;
        if (unsent.length > 0 && !confirm(`You have ${what} from this phone. Sign out anyway?`)) return;
        const photos = unsentPhotos(user.id);
        const many = photos.length === 1 ? "A photo isn't" : `${photos.length} photos aren't`;
        if (photos.length > 0 && !confirm(`${many} sent yet, and signing out deletes ${photos.length === 1 ? "it" : "them"}. Sign out anyway?`)) return;
        for (const d of unsent) forget(user.id, d.visit);
        for (const p of photos) throwAway(p.id);
        await api("POST", "/auth/sign-out").catch(() => {});
        navigate("/", { replace: true });
        setUser(null);
      }}
    />
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

// Registered only so the app can be installed to the home screen. It never caches data (ADR 0003).
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("/sw.js").catch(() => {});
}
