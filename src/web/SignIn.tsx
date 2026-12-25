import { useEffect, useState, type FormEvent } from "react";
import { APP_NAME } from "../domain/app-name";
import { api, type User } from "./api";
import { ErrorText, explain } from "./ui";

const ERRORS: Record<string, string> = {
  email_not_set_up: "The app can't send email yet, so no code can reach you. The owner has to connect the email service in Cloudflare first.",
  too_many_tries: "Too many tries from this connection. Wait an hour, then try again.",
  invalid_code: "That code didn't work. It may be wrong or older than 10 minutes.",
};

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
      setMessage(explain(err, "Couldn't send a code.", ERRORS));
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
      setMessage(explain(err, "Couldn't sign in.", ERRORS));
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell narrow stack">
      <h1>{APP_NAME}</h1>
      {notice && step === "email" && <p role="status">{notice}</p>}
      {step === "email" ? (
        <form onSubmit={requestCode} className="stack">
          <label>
            Email
            <input type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </label>
          <button disabled={busy}>{busy ? "Sending…" : "Email me a sign-in code"}</button>
          {firstLogin && <a className="big-link" href="/setup">Nobody has signed in yet. Make the first login</a>}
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
      <ErrorText>{message}</ErrorText>
    </main>
  );
}
