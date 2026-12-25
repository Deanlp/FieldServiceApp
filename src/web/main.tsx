import { lazy, StrictMode, Suspense, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { FEATURES } from "../domain/features";
import { api, ApiError, type User } from "./api";
import { Contacts } from "./Contacts";
import { JobList, JobView } from "./Jobs";
import { WaitingForParts } from "./Parts";
import { Board } from "./Schedule";
import { StatsView } from "./Stats";
const LiveView = lazy(() => import("./Live"));
import { TechDay } from "./TechDay";
import { SignIn } from "./SignIn";
import { Users } from "./Users";
import { SettingsView } from "./Travel";
import { WarrantyOverview } from "./Warranty";
import "./styles.css";

function App() {
  const [user, setUser] = useState<User | null | undefined>(undefined);
  const [tab, setTab] = useState<"jobs" | "board" | "live" | "parts" | "warranty" | "contacts" | "stats" | "settings" | "users">("jobs");
  const [openJob, setOpenJob] = useState<string | null>(null);
  const [offline, setOffline] = useState(false);

  useEffect(() => {
    api<User>("GET", "/me")
      .then(setUser)
      .catch((err) => (err instanceof ApiError && err.status === 401 ? setUser(null) : setOffline(true)));
  }, []);

  if (offline) return <main className="shell"><p className="error">Can't reach the server. Check your connection.</p></main>;
  if (user === undefined) return <main className="shell"><p className="muted">Loading…</p></main>;
  if (user === null) return <SignIn onSignedIn={setUser} />;

  async function signOut() {
    await api("POST", "/auth/sign-out").catch(() => {});
    setUser(null);
  }

  return (
    <main className="shell stack">
      <header className="topbar">
        <div>
          <h1>Happy Home</h1>
          <p className="muted small">
            {user.name} · {user.role === "office" ? "Office" : "Technician"}
          </p>
        </div>
        <button className="secondary" onClick={signOut}>Sign out</button>
      </header>
      {user.role === "office" ? (
        <>
          <nav className="tabs">
            <button className={tab === "jobs" ? "" : "secondary"} onClick={() => { setTab("jobs"); setOpenJob(null); }}>Jobs</button>
            <button className={tab === "board" ? "" : "secondary"} onClick={() => { setTab("board"); setOpenJob(null); }}>Board</button>
            {FEATURES.liveMap && <button className={tab === "live" ? "" : "secondary"} onClick={() => { setTab("live"); setOpenJob(null); }}>Live</button>}
            <button className={tab === "parts" ? "" : "secondary"} onClick={() => { setTab("parts"); setOpenJob(null); }}>Parts</button>
            {FEATURES.warranty && <button className={tab === "warranty" ? "" : "secondary"} onClick={() => { setTab("warranty"); setOpenJob(null); }}>Warranty</button>}
            <button className={tab === "contacts" ? "" : "secondary"} onClick={() => setTab("contacts")}>Contacts</button>
            {FEATURES.stats && <button className={tab === "stats" ? "" : "secondary"} onClick={() => setTab("stats")}>Stats</button>}
            {FEATURES.travelKm && <button className={tab === "settings" ? "" : "secondary"} onClick={() => setTab("settings")}>Settings</button>}
            {user.isOwner && <button className={tab === "users" ? "" : "secondary"} onClick={() => setTab("users")}>Users</button>}
          </nav>
          {tab === "users" && user.isOwner ? (
            <Users me={user} />
          ) : tab === "contacts" ? (
            <Contacts />
          ) : FEATURES.stats && tab === "stats" ? (
            <StatsView />
          ) : FEATURES.travelKm && tab === "settings" ? (
            <SettingsView />
          ) : tab === "board" && !openJob ? (
            <Board onOpenJob={setOpenJob} />
          ) : FEATURES.liveMap && tab === "live" && !openJob ? (
            <Suspense fallback={<p className="muted">Loading map…</p>}>
              <LiveView onOpenJob={(id) => setOpenJob(id)} />
            </Suspense>
          ) : tab === "parts" && !openJob ? (
            <WaitingForParts onOpenJob={setOpenJob} />
          ) : FEATURES.warranty && tab === "warranty" && !openJob ? (
            <WarrantyOverview onOpenJob={setOpenJob} />
          ) : openJob ? (
            <JobView key={openJob} id={openJob} onBack={() => setOpenJob(null)} onOpenContact={() => setTab("contacts")} />
          ) : (
            <JobList onOpen={setOpenJob} />
          )}
        </>
      ) : (
        <TechDay />
      )}
    </main>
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
