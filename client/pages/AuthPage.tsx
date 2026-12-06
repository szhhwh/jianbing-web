import { useState } from "preact/hooks";
import type { Me } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import { api, errMsg } from "../api";
import { openAuth, routes, showHome, type AuthMode } from "../router";
import { toast } from "../ui/Toast";
import { useTurnstile } from "../ui/useTurnstile";

export function AuthPage(props: { mode: AuthMode; next: string | null; onAuthed: (u: Me) => void }) {
  const { mode, next } = props;
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [password2, setPassword2] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [recovery, setRecovery] = useState<{ code: string; user: Me } | null>(null);
  const [saved, setSaved] = useState(false);
  const requiresTurnstile = mode !== "recover";
  const turnstile = useTurnstile(requiresTurnstile && !recovery);

  async function submit(e: Event) {
    e.preventDefault();
    if (busy || (requiresTurnstile && !turnstile.token)) return;
    setError("");
    if ((mode === "register" || mode === "recover") && password !== password2) {
      setError(t("auth.passwordMismatch"));
      return;
    }
    setBusy(true);
    try {
      if (mode === "login") {
        const r = await api<{ user: Me }>("/api/auth/login", {
          body: { username, password, turnstileToken: turnstile.token },
        });
        props.onAuthed(r.user);
      } else if (mode === "register") {
        const r = await api<{ user: Me; recoveryCode: string }>("/api/auth/register", {
          body: { username, password, turnstileToken: turnstile.token },
        });
        setRecovery({ code: r.recoveryCode, user: r.user });
      } else {
        const r = await api<{ user: Me; recoveryCode: string }>("/api/auth/recover", {
          body: { username, recoveryCode: code, newPassword: password },
        });
        setRecovery({ code: r.recoveryCode, user: r.user });
      }
    } catch (err) {
      setError(errMsg(err));
      if (requiresTurnstile) turnstile.reset();
    } finally {
      setBusy(false);
    }
  }

  if (recovery) {
    return (
      <div class="page">
        <div class="brand">{t("app.name")}</div>
        <div class="card">
          <h2 style={{ marginTop: 0 }}>{t("auth.saveRecoveryTitle")}</h2>
          <p class="hint">
            {t("auth.saveRecoveryHint")}
          </p>
          <div class="recovery-code">{recovery.code}</div>
          <button
            class="btn block"
            onClick={() =>
              navigator.clipboard?.writeText(recovery.code).then(
                () => toast(t("common.copied")),
                () => toast(t("auth.copyFailedManual"), "error"),
              )
            }
          >
            {t("auth.copyRecoveryCode")}
          </button>
          <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "16px 0" }}>
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.currentTarget.checked)} />
            {t("auth.recoverySavedCheck")}
          </label>
          <button class="btn primary block" disabled={!saved} onClick={() => props.onAuthed(recovery.user)}>
            {t("auth.enterGame")}
          </button>
        </div>
      </div>
    );
  }

  const title = { login: t("auth.login"), register: t("auth.register"), recover: t("auth.recover") }[mode];

  return (
    <div class="page">
      <div class="brand">{t("app.name")}</div>
      <div class="brand-sub">{t("app.subtitle")}</div>
      <form class="card" onSubmit={submit}>
        <h2 style={{ marginTop: 0 }}>{title}</h2>
        <div class="field">
          <label for="u">{t("auth.usernameLabel")}</label>
          <input
            id="u"
            class="input"
            autocomplete="username"
            autocapitalize="off"
            value={username}
            onInput={(e) => setUsername(e.currentTarget.value)}
            placeholder={mode === "register" ? t("auth.usernamePlaceholder") : ""}
            required
          />
        </div>
        {mode === "recover" && (
          <div class="field">
            <label for="c">{t("auth.recoveryCodeLabel")}</label>
            <input
              id="c"
              class="input"
              autocapitalize="characters"
              value={code}
              onInput={(e) => setCode(e.currentTarget.value)}
              placeholder="XXXX-XXXX-XXXX-XXXX"
              required
            />
          </div>
        )}
        <div class="field">
          <label for="p">{mode === "recover" ? t("auth.newPasswordLabel") : t("auth.passwordLabel")}</label>
          <input
            id="p"
            class="input"
            type="password"
            autocomplete={mode === "login" ? "current-password" : "new-password"}
            value={password}
            onInput={(e) => setPassword(e.currentTarget.value)}
            placeholder={mode === "login" ? "" : t("auth.passwordPlaceholder")}
            required
          />
        </div>
        {mode !== "login" && (
          <div class="field">
            <label for="p2">{t("auth.confirmPasswordLabel")}</label>
            <input
              id="p2"
              class="input"
              type="password"
              autocomplete="new-password"
              value={password2}
              onInput={(e) => setPassword2(e.currentTarget.value)}
              required
            />
          </div>
        )}
        {requiresTurnstile && (
          <div class="field">
            <div ref={turnstile.container} />
            {turnstile.loading && <div class="hint" role="status">{t("turnstile.loading")}</div>}
            {turnstile.error && (
              <>
                <div class="error" role="alert">{turnstile.error}</div>
                <button type="button" class="btn" onClick={turnstile.retry}>{t("turnstile.retry")}</button>
              </>
            )}
          </div>
        )}
        {error && <div class="error" role="alert">{error}</div>}
        <button class="btn primary block" disabled={busy || (requiresTurnstile && !turnstile.token)}>
          {busy ? t("common.pleaseWait") : title}
        </button>
        <div class="auth-links">
          {mode === "login" ? (
            <>
              <a href={routes.auth("register", next)} onClick={followAuthLink}>
                {t("auth.noAccountRegister")}
              </a>
              <a href={routes.auth("recover", next)} onClick={followAuthLink}>
                {t("auth.forgotPassword")}
              </a>
            </>
          ) : (
            <a href={routes.auth("login", next)} onClick={followAuthLink}>
              {t("auth.hasAccountLogin")}
            </a>
          )}
        </div>
      </form>
      <button class="btn block guest-entry" onClick={() => showHome("local")}>
        {t("start.guestPlay")}
      </button>
    </div>
  );
}

function followAuthLink(event: MouseEvent & { currentTarget: HTMLAnchorElement }) {
  if (event.button !== 0 || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  openAuth(event.currentTarget.pathname + event.currentTarget.search);
}
