import { useEffect, useState, type FormEvent } from "react";
import { api, ApiError, type User } from "./api";

const NO_EMAIL = "The app can't send email yet, so no code can reach you. The owner has to connect the email service in Cloudflare first.";
const TOO_MANY = "Too many tries from this connection. Wait an hour, then try again.";

/** `codeSentTo`: a code is already on its way to this address. `notice`: why the person is here. */
export function SignIn({ onSignedIn, codeSentTo, notice }: { onSignedIn: (user: User) => void; codeSentTo?: string; notice?: string }) {
  const [step, setStep] = useState<"email" | "code">(codeSentTo ? "code" : "email");
  const [email, setEmail] = useState(codeSentTo ?? "");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [firstLogin, setFirstLogin] = useState(false);
  useEffect(() => {
    api<{ open: boolean }>("GET", "/setup").then((s) => setFirstLogin(s.open), () => {});
  }, []);

  async function requestCode(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      await api("POST", "/auth/request-code", { email });
      setStep("code");
    } catch (err) {
      setMessage(err instanceof ApiError && err.status === 429 ? TOO_MANY : err instanceof ApiError && err.code === "email_not_set_up" ? NO_EMAIL : "Couldn't send a code. Check your connection and try again.");
    } finally {
      setBusy(false);
    }
  }

  async function verify(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      onSignedIn(await api<User>("POST", "/auth/verify", { email, code }));
    } catch (err) {
      setMessage(
        err instanceof ApiError && err.status === 401
          ? "That code didn't work. It may be wrong or older than 10 minutes."
          : err instanceof ApiError && err.status === 429
            ? TOO_MANY
            : "Couldn't sign in. Check your connection and try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell narrow">
      <h1>Happy Home Field Service</h1>
      {notice && step === "email" && <p role="status">{notice}</p>}
      {step === "email" ? (
        <form onSubmit={requestCode} className="stack">
          <label>
            Email
            <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button disabled={busy}>{busy ? "Sending…" : "Email me a sign-in code"}</button>
          {firstLogin && <a href="/setup">Nobody has signed in yet. Make the first login</a>}
        </form>
      ) : (
        <form onSubmit={verify} className="stack">
          <p className="muted">If {email} has an account, a 6-digit code is on its way.</p>
          <label>
            Code
            <input
              inputMode="numeric"
              autoComplete="one-time-code"
              pattern="\d{6}"
              maxLength={6}
              required
              value={code}
              onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            />
          </label>
          <button disabled={busy || code.length !== 6}>{busy ? "Checking…" : "Sign in"}</button>
          <button type="button" className="link" onClick={() => { setStep("email"); setCode(""); }}>
            Use a different email
          </button>
        </form>
      )}
      {message && <p className="error" role="alert">{message}</p>}
    </main>
  );
}
