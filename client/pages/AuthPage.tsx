import { useState } from "preact/hooks";
import type { Me } from "../../shared/protocol";
import { api, errMsg } from "../api";
import { navigate, safeNext } from "../router";
import { toast } from "../ui/Toast";
import { useTurnstile } from "../ui/useTurnstile";

type Mode = "login" | "register" | "recover";

export function AuthPage(props: { mode: Mode; onAuthed: (u: Me) => void }) {
  const { mode } = props;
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

  const next = new URLSearchParams(location.search).get("next");
  const go = (m: Mode) => navigate(`/${m}${next ? `?next=${encodeURIComponent(next)}` : ""}`);

  const finish = (u: Me) => {
    props.onAuthed(u);
    navigate(safeNext(next), true);
  };

  async function submit(e: Event) {
    e.preventDefault();
    if (busy || (requiresTurnstile && !turnstile.token)) return;
    setError("");
    if ((mode === "register" || mode === "recover") && password !== password2) {
      setError("两次输入的密码不一致");
      return;
    }
    setBusy(true);
    try {
      if (mode === "login") {
        const r = await api<{ user: Me }>("/api/auth/login", {
          body: { username, password, turnstileToken: turnstile.token },
        });
        finish(r.user);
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
        <div class="brand">诗词摊煎饼</div>
        <div class="card">
          <h2 style={{ marginTop: 0 }}>请保存你的恢复码</h2>
          <p class="hint">
            忘记密码时，凭用户名和恢复码即可重设密码。恢复码只显示这一次，使用后会自动更换。请截图或抄写保存。
          </p>
          <div class="recovery-code">{recovery.code}</div>
          <button
            class="btn block"
            onClick={() =>
              navigator.clipboard?.writeText(recovery.code).then(
                () => toast("已复制"),
                () => toast("复制失败，请手动抄写", "error"),
              )
            }
          >
            复制恢复码
          </button>
          <label style={{ display: "flex", gap: 8, alignItems: "center", margin: "16px 0" }}>
            <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.currentTarget.checked)} />
            我已妥善保存恢复码
          </label>
          <button class="btn primary block" disabled={!saved} onClick={() => finish(recovery.user)}>
            进入游戏
          </button>
        </div>
      </div>
    );
  }

  const title = { login: "登录", register: "注册", recover: "找回密码" }[mode];

  return (
    <div class="page">
      <div class="brand">诗词摊煎饼</div>
      <div class="brand-sub">一句接一句，越摊越大</div>
      <form class="card" onSubmit={submit}>
        <h2 style={{ marginTop: 0 }}>{title}</h2>
        <div class="field">
          <label for="u">用户名</label>
          <input
            id="u"
            class="input"
            autocomplete="username"
            autocapitalize="off"
            value={username}
            onInput={(e) => setUsername(e.currentTarget.value)}
            placeholder={mode === "register" ? "2–16 位汉字、字母、数字或下划线" : ""}
            required
          />
        </div>
        {mode === "recover" && (
          <div class="field">
            <label for="c">恢复码</label>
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
          <label for="p">{mode === "recover" ? "新密码" : "密码"}</label>
          <input
            id="p"
            class="input"
            type="password"
            autocomplete={mode === "login" ? "current-password" : "new-password"}
            value={password}
            onInput={(e) => setPassword(e.currentTarget.value)}
            placeholder={mode === "login" ? "" : "至少 8 位"}
            required
          />
        </div>
        {mode !== "login" && (
          <div class="field">
            <label for="p2">确认密码</label>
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
            {turnstile.loading && <div class="hint" role="status">正在加载验证码…</div>}
            {turnstile.error && (
              <>
                <div class="error" role="alert">{turnstile.error}</div>
                <button type="button" class="btn" onClick={turnstile.retry}>重试验证码</button>
              </>
            )}
          </div>
        )}
        {error && <div class="error" role="alert">{error}</div>}
        <button class="btn primary block" disabled={busy || (requiresTurnstile && !turnstile.token)}>
          {busy ? "请稍候…" : title}
        </button>
        <div class="auth-links">
          {mode === "login" ? (
            <>
              <a href="#" onClick={(e) => (e.preventDefault(), go("register"))}>
                没有账号？注册
              </a>
              <a href="#" onClick={(e) => (e.preventDefault(), go("recover"))}>
                忘记密码
              </a>
            </>
          ) : (
            <a href="#" onClick={(e) => (e.preventDefault(), go("login"))}>
              已有账号？登录
            </a>
          )}
        </div>
      </form>
      <button class="btn block guest-entry" onClick={() => navigate("/guest")}>
        单人游玩
      </button>
    </div>
  );
}
