import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import type { PwaUpdateState } from "../pwa-update";
import { HomeFooter } from "../ui/HomeFooter";
import { LIMITS, type Me, type RoomSummary } from "../../shared/protocol";
import { getUsernameIssue, normalizeUsername, USERNAME_LENGTH } from "../../shared/username";
import { t, zhCN } from "../../shared/i18n";
import { api, ApiError, errMsg } from "../api";
import { writeHomeMode } from "../home-mode";
import { BoardSizeField, readBoardSize } from "../ui/BoardSizeField";
import { DeduplicateField } from "../ui/BoardSettingsForm";
import { openPage, openPanel, routes, showHome, useRoute } from "../router";
import { Icon } from "../ui/Icon";
import { Tabs } from "../ui/Tabs";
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
  onUserUpdated: (user: Me) => void;
  onLogout: () => void;
  onRetry: () => void;
  updateState: PwaUpdateState;
  onUpdate: () => void;
}) {
  const { user, local } = props;
  const { panel, closePanel, replacePanelWithPage } = useRoute();

  useLayoutEffect(() => {
    writeHomeMode(local ? "local" : "online");
  }, [local]);

  return (
    <main class="page home-page">
      <div class="home-header">
        <h1>{t("app.name")}</h1>
        {user && (
          <button class="btn ghost small" onClick={() => openPanel({ kind: "account" })}>
            {user.username}
            <Icon name="chevronDown" size="xs" />
          </button>
        )}
      </div>
      <Tabs
        class="play-modes"
        kind="page"
        label={t("home.playModesAria")}
        active={local ? "local" : "online"}
        onPick={(mode) => showHome(mode)}
        items={[
          { key: "online", label: t("home.onlineRooms") },
          { key: "local", label: t("home.localBoards") },
        ]}
      />
      <section hidden={local} aria-label={t("home.onlineRooms")}>
        {user ? (
          <RoomsPanel key={user.id} active={!local} connection={props.connection} connectionError={props.connectionError} onRetry={props.onRetry} />
        ) : (
          <div class="room-list" aria-label={t("home.roomListAria")}>
            {props.connection === "ready" ? (
              <button class="btn primary block" onClick={() => openPage(routes.auth("login"))}>{t("home.loginToPlay")}</button>
            ) : (
              <RoomConnectionInfo connection={props.connection} error={props.connectionError} onRetry={props.onRetry} />
            )}
          </div>
        )}
      </section>
      {local && <LocalBoardsPanel />}
      <HomeFooter state={props.updateState} onApply={props.onUpdate} />
      {user && (panel?.kind === "account" || panel?.kind === "account-password" || panel?.kind === "account-recovery" || panel?.kind === "account-username") && (
        <AccountSheet
          user={user}
          view={panel.kind}
          onClose={closePanel}
          onLogout={props.onLogout}
          onLoggedOut={() => replacePanelWithPage(routes.auth("login"))}
          onUserUpdated={props.onUserUpdated}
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
  const { panel, closePanel, replacePanelWithPage } = useRoute();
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
      <button class="btn primary block" disabled={!ready} onClick={() => openPanel({ kind: "new-room" })}>
        <Icon name="plus" size="sm" />
        {t("home.createRoomBtn")}
      </button>

      <Tabs
        label={t("home.roomTabsAria")}
        active={tab}
        onPick={pickTab}
        items={[
          { key: "owned", label: `${t("home.tabOwned")}${lists ? ` ${lists.owned.length}` : ""}` },
          { key: "joined", label: `${t("home.tabJoined")}${lists ? ` ${lists.joined.length}` : ""}` },
          { key: "deleted", label: t("home.tabDeleted") },
        ]}
      />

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
              onClick={() => openPage(routes.room(r.id))}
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

      {props.active && ready && panel?.kind === "new-room" && (
        <CreateRoomSheet
          onClose={closePanel}
          onCreated={(id) => replacePanelWithPage(routes.room(id))}
        />
      )}
    </>
  );
}

function CreateRoomSheet(props: { onClose: () => void; onCreated: (id: string) => void }) {
  const [name, setName] = useState("");
  const [deduplicateLines, setDeduplicate] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function submit(e: Event) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      const size = readBoardSize(e.currentTarget as HTMLFormElement);
      const r = await api<{ room: { id: string } }>("/api/rooms", { body: { name, size, deduplicateLines } });
      props.onCreated(r.room.id);
    } catch (err) {
      setError(errMsg(err));
      setBusy(false);
    }
  }
  return (
    <Sheet title={t("home.createRoomTitle")} onClose={props.onClose} closeDisabled={busy}>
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
        <BoardSizeField first />
        <DeduplicateField value={deduplicateLines} onChange={setDeduplicate} />
        {error && <div class="error">{error}</div>}
        <div class="sheet-actions">
          <button type="button" class="btn" onClick={props.onClose} disabled={busy}>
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

function AccountSheet(props: {
  user: Me;
  view: "account" | "account-password" | "account-recovery" | "account-username";
  onClose: () => void;
  onLogout: () => void;
  onLoggedOut: () => void;
  onUserUpdated: (user: Me) => void;
}) {
  const [busy, setBusy] = useState(false);
  return (
    <Sheet
      title={props.view === "account-username" ? t("home.changeUsername") : props.user.username}
      onClose={props.onClose}
      closeDisabled={busy}
      animateExit={props.view === "account"}
    >
      {props.view === "account-username" ? (
        <UsernameForm user={props.user} onClose={props.onClose} onSaved={props.onUserUpdated} busy={busy} setBusy={setBusy} />
      ) : (
        <AccountSettings
          key={props.view}
          view={props.view}
          onClose={props.onClose}
          onLogout={props.onLogout}
          onLoggedOut={props.onLoggedOut}
          busy={busy}
          setBusy={setBusy}
        />
      )}
    </Sheet>
  );
}

function AccountSettings(props: {
  view: "account" | "account-password" | "account-recovery";
  onClose: () => void;
  onLogout: () => void;
  onLoggedOut: () => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { busy, setBusy } = props;
  const [oldPw, setOldPw] = useState("");
  const [newPw, setNewPw] = useState("");
  const [error, setError] = useState("");
  const [code, setCode] = useState("");

  async function logout() {
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/logout", { body: {} });
      props.onLogout();
      props.onLoggedOut();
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
    <>
      {props.view === "account" && (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <button class="btn block" disabled={busy} onClick={() => openPanel({ kind: "account-username" })}>
            {t("home.changeUsername")}
          </button>
          <button class="btn block" disabled={busy} onClick={() => openPanel({ kind: "account-password" })}>
            {t("home.changePassword")}
          </button>
          <button class="btn block" disabled={busy} onClick={() => openPanel({ kind: "account-recovery" })}>
            {t("home.regenerateRecovery")}
          </button>
          <button class="btn danger block" disabled={busy} onClick={logout}>
            {t("home.logout")}
          </button>
          {error && <div class="error" role="alert">{error}</div>}
        </div>
      )}
      {props.view === "account-password" && (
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
            <button type="button" class="btn" onClick={props.onClose} disabled={busy}>
              {t("common.back")}
            </button>
            <button class="btn primary" disabled={busy}>
              {t("common.save")}
            </button>
          </div>
        </form>
      )}
      {props.view === "account-recovery" &&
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
              <button type="button" class="btn" onClick={props.onClose} disabled={busy}>
                {t("common.back")}
              </button>
              <button class="btn primary" disabled={busy}>
                {t("home.generate")}
              </button>
            </div>
          </form>
        ))}
    </>
  );
}

function UsernameForm(props: {
  user: Me;
  onClose: () => void;
  onSaved: (user: Me) => void;
  busy: boolean;
  setBusy: (busy: boolean) => void;
}) {
  const { busy, setBusy } = props;
  const [name, setName] = useState(props.user.username);
  const [requestError, setRequestError] = useState<{ message: string; duplicate: boolean }>();
  const [composing, setComposing] = useState(false);
  const [blurred, setBlurred] = useState(false);
  const username = normalizeUsername(name);
  const issue = getUsernameIssue(username);
  const validationError = issue && (username || blurred) ? t(`home.usernameErrors.${issue}`, USERNAME_LENGTH) : "";
  const duplicateError = requestError?.duplicate ? requestError.message : "";
  const fieldError = composing ? "" : validationError || duplicateError;
  const canSave = !busy && !composing && !issue && username !== props.user.username && !requestError?.duplicate;

  function updateName(value: string) {
    setName(value);
    setRequestError(undefined);
  }

  async function submit(e: Event) {
    e.preventDefault();
    if (!canSave) return;
    setBusy(true);
    setRequestError(undefined);
    try {
      const { user } = await api<{ user: Me }>("/api/me/username", { body: { username } });
      props.onSaved(user);
      toast(t("home.usernameChanged"));
      props.onClose();
    } catch (error) {
      setRequestError({ message: errMsg(error), duplicate: error instanceof ApiError && error.status === 409 });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div class="field">
        <label for="account-username">{t("home.newUsernameLabel")}</label>
        <input
          id="account-username"
          class="input"
          autocomplete="username"
          autocapitalize="off"
          spellcheck={false}
          value={name}
          onInput={(e) => updateName(e.currentTarget.value)}
          onBlur={() => setBlurred(true)}
          onCompositionStart={() => setComposing(true)}
          onCompositionEnd={(e) => {
            updateName(e.currentTarget.value);
            setComposing(false);
          }}
          aria-invalid={fieldError ? true : undefined}
          aria-describedby="account-username-feedback account-username-hint"
          disabled={busy}
          required
        />
        <span id="account-username-feedback" class={fieldError ? "hint field-error" : "hint"} aria-live="polite">
          {fieldError || t("home.usernameRules", USERNAME_LENGTH)}
        </span>
      </div>
      <p class="hint" id="account-username-hint">{t("home.changeUsernameHint")}</p>
      {requestError && !requestError.duplicate && <div class="error" role="alert">{requestError.message}</div>}
      <div class="sheet-actions">
        <button type="button" class="btn" onClick={props.onClose} disabled={busy}>{t("common.back")}</button>
        <button class="btn primary" disabled={!canSave}>{t(busy ? "common.saving" : "common.save")}</button>
      </div>
    </form>
  );
}
