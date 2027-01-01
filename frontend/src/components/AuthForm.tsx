import { useState } from "react";
import { errorCode, login, register, setAuth } from "../api";
import { useT } from "../i18n";

interface Props {
  onAuthed: (email: string) => void;
  initialMode: "login" | "register";
}

export default function AuthForm({ onAuthed, initialMode }: Props) {
  const t = useT();
  const [mode, setMode] = useState(initialMode);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");
    setBusy(true);
    try {
      const resp = mode === "login" ? await login(email, password) : await register(email, password);
      setAuth(resp.token, resp.email);
      onAuthed(resp.email);
    } catch (err) {
      setError(errorCode(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={handleSubmit} className="stack">
      <div>
        <h2 className="l">{mode === "login" ? t.login : t.registerAction}</h2>
        <p>{t.authSubtitle}</p>
      </div>
      <label className="field">
        <span>{t.email}</span>
        <input type="email" required autoComplete="email" autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
      </label>
      <div className="field">
        <label className="legend" htmlFor="password">{t.password}</label>
        <input id="password" type="password" required minLength={8}
          autoComplete={mode === "login" ? "current-password" : "new-password"}
          aria-describedby={mode === "register" ? "password-hint" : undefined}
          value={password} onChange={(e) => setPassword(e.target.value)} />
        {mode === "register" && <small id="password-hint">{t.passwordHint}</small>}
      </div>

      {error && (
        <p role="alert" className="wrong">
          {t.apiErrors[error] ?? t.apiErrors.request_failed}
        </p>
      )}

      <div>
        <button type="submit" disabled={busy} className="in-glass btn solid wide">
          {mode === "login" ? t.login : t.registerAction}
        </button>
        <button
          type="button"
          onClick={() => {
            setError(""); // it was about the other form
            setMode(mode === "login" ? "register" : "login");
          }}
          className="btn wide"
        >
          {mode === "login" ? t.needAccount : t.haveAccount}
        </button>
      </div>
    </form>
  );
}
