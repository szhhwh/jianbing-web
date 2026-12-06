import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PwaUpdateState } from "../pwa-update";
import { UpdateIndicator } from "../ui/UpdateIndicator";
import { LIMITS, type Me, type RoomSummary } from "../../shared/protocol";
import { t, zhCN } from "../../shared/i18n";
import { api, errMsg } from "../api";
import { writeHomeMode } from "../home-mode";
import { navigate } from "../router";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";
import { toast } from "../ui/Toast";
import { LocalBoardsPanel } from "./LocalBoardsPage";

export type ConnectionStatus = "checking" | "ready" | "offline" | "failed";

type Lists = { owned: RoomSummary[]; joined: RoomSummary[]; deleted: RoomSummary[] };
type Tab = keyof Lists;

function ago(ts: number) {
  const d = Date.now() - ts;
  if (d < 60_000) return t("home.justNow");
  if (d < 3600_000) return t("home.minutesAgo", { count: Math.floor(d / 60_000) });
  if (d < 86400_000) return t("home.hoursAgo", { count: Math.floor(d / 3600_000) });
  if (d < 30 * 86400_000) return t("home.daysAgo", { count: Math.floor(d / 86400_000) });
  return new Date(ts).toLocaleDateString("zh-CN");
}

function firstChar(name: string) {
  return Array.from(name)[0] ?? t("app.fallbackSealChar");
}

export function HomePage(props: {
  user: Me | null | undefined;
  local: boolean;
  connection: ConnectionStatus;
  connectionError: string;
  onLogout: () => void;
  onRetry: () => void;
  updateState: PwaUpdateState;
  onUpdate: () => void;
}) {
  const { user, local } = props;
  const [account, setAccount] = useState(false);

  useLayoutEffect(() => {
    writeHomeMode(local ? "local" : "online");
  }, [local]);

  function pickMode(event: MouseEvent, path: string) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (path !== location.pathname) navigate(path);
  }

  return (
    <main class="page home-page">
      <div class="home-header">
        <h1>{t("app.name")}</h1>
        {user && (
          <button class="btn ghost small" onClick={() => setAccount(true)}>
            {user.username}
            <Icon name="chevronDown" size="xs" />
          </button>
        )}
      </div>
      <nav class="play-modes" aria-label={t("home.playModesAria")}>
        <a href="/" aria-current={!local ? "page" : undefined} onClick={(event) => pickMode(event, "/")}>
          {t("home.onlineRooms")}
        </a>
        <a href="/guest" aria-current={local ? "page" : undefined} onClick={(event) => pickMode(event, "/guest")}>
          {t("home.localBoards")}
        </a>
      </nav>
      <section hidden={local} aria-label={t("home.onlineRooms")}>
        {user ? (
          <RoomsPanel key={user.id} active={!local} connection={props.connection} connectionError={props.connectionError} onRetry={props.onRetry} />
        ) : (
          <div class="room-list" aria-label={t("home.roomListAria")}>
            {props.connection === "ready" ? (
              <button class="btn primary block" onClick={() => navigate("/login")}>{t("home.loginToPlay")}</button>
            ) : (
              <RoomConnectionInfo connection={props.connection} error={props.connectionError} onRetry={props.onRetry} />
            )}
          </div>
        )}
      </section>
      {local && <LocalBoardsPanel />}
      <UpdateIndicator state={props.updateState} onApply={props.onUpdate} />
      {user && account && (
        <AccountSheet
          user={user}
          onClose={() => setAccount(false)}
          onLogout={() => {
            setAccount(false);
            props.onLogout();
          }}
        />
      )}
    </main>
  );
}

function RoomListLoading({ label }: { label: string }) {
  return (
    <div class="center-fill room-list-loading" role="status" aria-label={label}>
      <div class="loader" aria-hidden="true">
        {zhCN.app.loaderChars.map((ch) => (
          <span key={ch}>{ch}</span>
        ))}
      </div>
    </div>
  );
}

function RoomConnectionInfo(props: { connection: Exclude<ConnectionStatus, "ready">; error: string; onRetry: () => void }) {
  if (props.connection === "checking") return <RoomListLoading label={t("home.connectingOnline")} />;
  if (props.connection === "offline") {
    return <div class="empty" role="status">{t("home.offlineEmpty")}</div>;
  }
  return (
    <div class="error" role="alert">
      {props.error}{" "}
      <button class="btn small" onClick={props.onRetry}>{t("start.retryOnline")}</button>
    </div>
  );
}

function RoomsPanel(props: { active: boolean; connection: ConnectionStatus; connectionError: string; onRetry: () => void }) {
  const [lists, setLists] = useState<Lists | null>(null);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<Tab>(() => (sessionStorage.getItem("jb:tab") as Tab) || "owned");
  const [creating, setCreating] = useState(false);
  const request = useRef<AbortController>();
  const ready = props.connection === "ready";
  const enabled = props.active && ready;

  async function load() {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setError("");
    try {
      const result = await api<Lists>("/api/rooms", { signal: controller.signal });
      if (!controller.signal.aborted) setLists(result);
    } catch (error) {
      if (!controller.signal.aborted) {
        setLists(null);
        setError(errMsg(error));
      }
    }
  }

  useEffect(() => {
    if (!enabled) return;
    void load();
    const onVis = () => document.visibilityState === "visible" && load();
    document.addEventListener("visibilitychange", onVis);
    return () => {
      request.current?.abort();
      document.removeEventListener("visibilitychange", onVis);
    };
  }, [enabled]);

  const pickTab = (t: Tab) => {
    setTab(t);
    sessionStorage.setItem("jb:tab", t);
  };

  async function restore(room: RoomSummary) {
    try {
      await api(`/api/rooms/${room.id}/restore`, { body: {} });
      toast(t("home.roomRestored", { name: room.name }));
      setLists(null);
      void load();
    } catch (e) {
      toast(errMsg(e), "error");
    }
  }

  const items = lists?.[tab] ?? [];

  return (
    <>
      <button class="btn primary block" disabled={!ready} onClick={() => setCreating(true)}>
        <Icon name="plus" size="sm" />
        {t("home.createRoomBtn")}
      </button>

      <div class="tabs" role="tablist">
        <button class={tab === "owned" ? "active" : ""} onClick={() => pickTab("owned")}>
          {t("home.tabOwned")}{lists ? ` ${lists.owned.length}` : ""}
        </button>
        <button class={tab === "joined" ? "active" : ""} onClick={() => pickTab("joined")}>
          {t("home.tabJoined")}{lists ? ` ${lists.joined.length}` : ""}
        </button>
        <button class={tab === "deleted" ? "active" : ""} onClick={() => pickTab("deleted")}>
          {t("home.tabDeleted")}
        </button>
      </div>

      <div class="room-list" aria-label={t("home.roomListAria")}>
        {props.connection !== "ready" && <RoomConnectionInfo connection={props.connection} error={props.connectionError} onRetry={props.onRetry} />}
        {ready && error && (
          <div class="error" role="alert">
            {error}{" "}
            <button class="btn small" onClick={() => void load()}>{t("common.retry")}</button>
          </div>
        )}
        {ready && !lists && !error && <RoomListLoading label={t("home.loadingRooms")} />}
        {ready && !error && lists && items.length === 0 && (
          <div class="empty">
            {tab === "owned" && t("home.emptyOwned")}
            {tab === "joined" && t("home.emptyJoined")}
            {tab === "deleted" && t("home.emptyDeleted", { days: LIMITS.purgeDays })}
          </div>
        )}
        {ready && items.map((r, i) =>
          tab === "deleted" ? (
            <div class="room-card" key={r.id} style={{ animationDelay: `${Math.min(i, 10) * 40}ms` }}>
              <div class="seal" style={{ background: "#9b8f82" }}>
                {firstChar(r.name)}
              </div>
              <div class="meta">
                <div class="name">{r.name}</div>
                <div class="sub">
                  {r.purgeAt ? t("home.purgeInDays", { days: Math.max(1, Math.ceil((r.purgeAt - Date.now()) / 86400_000)) }) : ""}
                </div>
              </div>
              <button class="btn small" onClick={() => restore(r)}>
                {t("home.restore")}
              </button>
            </div>
          ) : (
            <button
              class="room-card"
              key={r.id}
              style={{ animationDelay: `${Math.min(i, 10) * 40}ms` }}
              onClick={() => navigate(`/r/${r.id}`)}
            >
              <div class="seal">{firstChar(r.name)}</div>
              <div class="meta">
                <div class="name">{r.name}</div>
                <div class="sub">
                  {tab === "joined" ? t("home.ownerPrefix", { name: r.ownerName }) : ""}
                  {t("common.lineCount", { count: r.lineCount })} · {t("home.memberCount", { count: r.memberCount })} · {ago(r.lastActiveAt)}
                </div>
              </div>
              <Icon name="chevronRight" size="sm" class="room-card-chevron" />
            </button>
          ),
        )}
      </div>

      {ready && <details class="card rules" style={{ marginTop: 24, boxShadow: "none" }}>
        <summary>
          <Icon name="chevronRight" size="sm" class="rules-caret" />
          {t("home.rulesTitle")}
        </summary>
        {zhCN.home.rules.map((line, i) => (
          <p key={i}>{line}</p>
        ))}
      </details>}

      {ready && creating && (
        <CreateRoomSheet
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            navigate(`/r/${id}`);
          }}
        />
      )}
    </>
  );
}

function CreateRoomSheet(props: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ room: { id: string } }>("/api/rooms", { body: { name } });
      props.onCreated(r.room.id);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }
  return (
    <Sheet title={t("home.createRoomTitle")} onClose={props.onClose}>
      <form onSubmit={submit}>
        <div class="field">
          <label for="rn">{t("home.roomNameLabel")}</label>
          <input
            id="rn"
            class="input"
            value={name}
            maxLength={LIMITS.roomNameMax * 2}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder={t("home.roomNamePlaceholder")}
            autoFocus
            required
          />
        </div>
        {error && <div class="error">{error}</div>}
        <div class="sheet-actions">
          <button type="button" class="btn" onClick={props.onClose}>
            {t("common.cancel")}
          </button>
          <button class="btn primary" disabled={busy || !name.trim()}>
            {t("common.create")}
          </button>
        </div>
      </form>
    </Sheet>
  );
}

function AccountSheet(props: { user: Me; onClose: () => void; onLogout: () => void }) {
  const [view, setView] = useState<"menu" | "password" | "recovery">("menu");
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function logout() {
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/logout", { body: {} });
      props.onLogout();
      navigate("/login", true);
    } catch (error) {
      setError(errMsg(error));
    } finally {
      setBusy(false);
    }
  }

  async function changePassword(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/me/password", { body: { oldPassword: oldPw, newPassword: newPw } });
      toast(t("home.passwordChanged"));
      props.onClose();
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  async function newRecovery(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const r = await api<{ recoveryCode: string }>("/api/me/recovery-code", { body: { password: oldPw } });
      setCode(r.recoveryCode);
    } catch (err) {
      setError(errMsg(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Sheet title={props.user.username} onClose={props.onClose}>
      {view === "menu" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <button class="btn block" disabled={busy} onClick={() => { setError(""); setView("password"); }}>
            {t("home.changePassword")}
          </button>
          <button class="btn block" disabled={busy} onClick={() => { setError(""); setView("recovery"); }}>
            {t("home.regenerateRecovery")}
          </button>
          <button class="btn danger block" disabled={busy} onClick={logout}>
            {t("home.logout")}
          </button>
          {error && <div class="error" role="alert">{error}</div>}
        </div>
      )}
      {view === "password" && (
        <form onSubmit={changePassword}>
          <div class="field">
            <label>{t("home.oldPasswordLabel")}</label>
            <input
              class="input"
              type="password"
              autocomplete="current-password"
              value={oldPw}
              onInput={(e) => setOldPw(e.currentTarget.value)}
              required
            />
          </div>
          <div class="field">
            <label>{t("home.newPasswordWithHint")}</label>
            <input
              class="input"
              type="password"
              autocomplete="new-password"
              value={newPw}
              onInput={(e) => setNewPw(e.currentTarget.value)}
              required
            />
          </div>
          {error && <div class="error">{error}</div>}
          <div class="sheet-actions">
            <button type="button" class="btn" onClick={() => { setError(""); setView("menu"); }}>
              {t("common.back")}
            </button>
            <button class="btn primary" disabled={busy}>
              {t("common.save")}
            </button>
          </div>
        </form>
      )}
      {view === "recovery" &&
        (code ? (
          <div>
            <p class="hint">{t("home.recoveryRegeneratedHint")}</p>
            <div class="recovery-code">{code}</div>
            <button class="btn primary block" onClick={props.onClose}>
              {t("home.recoverySavedBtn")}
            </button>
          </div>
        ) : (
          <form onSubmit={newRecovery}>
            <div class="field">
              <label>{t("home.confirmCurrentPassword")}</label>
              <input
                class="input"
                type="password"
                autocomplete="current-password"
                value={oldPw}
                onInput={(e) => setOldPw(e.currentTarget.value)}
                required
              />
            </div>
            {error && <div class="error">{error}</div>}
            <div class="sheet-actions">
              <button type="button" class="btn" onClick={() => { setError(""); setView("menu"); }}>
                {t("common.back")}
              </button>
              <button class="btn primary" disabled={busy}>
                {t("home.generate")}
              </button>
            </div>
          </form>
        ))}
    </Sheet>
  );
}
