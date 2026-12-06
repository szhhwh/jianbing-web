import { useEffect, useRef, useState } from "preact/hooks";
import type { PwaUpdateState } from "../pwa-update";
import { UpdateIndicator } from "../ui/UpdateIndicator";
import { LIMITS, type Me, type RoomSummary } from "../../shared/protocol";
import { api, errMsg } from "../api";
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
  if (d < 60_000) return "刚刚";
  if (d < 3600_000) return `${Math.floor(d / 60_000)} 分钟前`;
  if (d < 86400_000) return `${Math.floor(d / 3600_000)} 小时前`;
  if (d < 30 * 86400_000) return `${Math.floor(d / 86400_000)} 天前`;
  return new Date(ts).toLocaleDateString("zh-CN");
}

function firstChar(name: string) {
  return Array.from(name)[0] ?? "诗";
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

  function pickMode(event: MouseEvent, path: string) {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (path !== location.pathname) navigate(path);
  }

  return (
    <main class="page home-page">
      <div class="home-header">
        <h1>诗词摊煎饼</h1>
        {user && (
          <button class="btn ghost small" onClick={() => setAccount(true)}>
            {user.username}
            <Icon name="chevronDown" size="xs" />
          </button>
        )}
      </div>
      <nav class="play-modes" aria-label="游玩方式">
        <a href="/" aria-current={!local ? "page" : undefined} onClick={(event) => pickMode(event, "/")}>
          联机房间
        </a>
        <a href="/guest" aria-current={local ? "page" : undefined} onClick={(event) => pickMode(event, "/guest")}>
          本地棋盘
        </a>
      </nav>
      <section hidden={local} aria-label="联机房间">
        {user ? (
          <RoomsPanel key={user.id} active={!local} connection={props.connection} connectionError={props.connectionError} onRetry={props.onRetry} />
        ) : (
          <div class="room-list" aria-label="房间列表">
            {props.connection === "ready" ? (
              <button class="btn primary block" onClick={() => navigate("/login")}>登录联机</button>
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
        <span>摊</span>
        <span>煎</span>
        <span>饼</span>
      </div>
    </div>
  );
}

function RoomConnectionInfo(props: { connection: Exclude<ConnectionStatus, "ready">; error: string; onRetry: () => void }) {
  if (props.connection === "checking") return <RoomListLoading label="正在连接联机服务" />;
  if (props.connection === "offline") {
    return <div class="empty" role="status">当前离线，联网后可以查看房间。</div>;
  }
  return (
    <div class="error" role="alert">
      {props.error}{" "}
      <button class="btn small" onClick={props.onRetry}>重试联机</button>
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
      toast(`已恢复「${room.name}」`);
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
        新建房间
      </button>

      <div class="tabs" role="tablist">
        <button class={tab === "owned" ? "active" : ""} onClick={() => pickTab("owned")}>
          我创建的{lists ? ` ${lists.owned.length}` : ""}
        </button>
        <button class={tab === "joined" ? "active" : ""} onClick={() => pickTab("joined")}>
          我加入的{lists ? ` ${lists.joined.length}` : ""}
        </button>
        <button class={tab === "deleted" ? "active" : ""} onClick={() => pickTab("deleted")}>
          最近删除
        </button>
      </div>

      <div class="room-list" aria-label="房间列表">
        {props.connection !== "ready" && <RoomConnectionInfo connection={props.connection} error={props.connectionError} onRetry={props.onRetry} />}
        {ready && error && (
          <div class="error" role="alert">
            {error}{" "}
            <button class="btn small" onClick={() => void load()}>重试</button>
          </div>
        )}
        {ready && !lists && !error && <RoomListLoading label="正在加载房间列表" />}
        {ready && !error && lists && items.length === 0 && (
          <div class="empty">
            {tab === "owned" && "还没有房间，新建一个，邀请朋友一起摊吧"}
            {tab === "joined" && "还没有加入别人的房间。打开朋友分享的邀请链接即可加入"}
            {tab === "deleted" && `删除的房间会在这里保留 ${LIMITS.purgeDays} 天，期间可以恢复`}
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
                  {r.purgeAt ? `${Math.max(1, Math.ceil((r.purgeAt - Date.now()) / 86400_000))} 天后彻底删除` : ""}
                </div>
              </div>
              <button class="btn small" onClick={() => restore(r)}>
                恢复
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
                  {tab === "joined" ? `房主 ${r.ownerName} · ` : ""}
                  {r.lineCount} 句 · {r.memberCount} 人 · {ago(r.lastActiveAt)}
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
          玩法说明
        </summary>
        <p>· 在房间里输入一句诗，拖到盘面上放下。诗句可以横排或竖排。</p>
        <p>· 新句中的字可以和盘面上相同的字共用一格，横竖都行，也可以同时与多句、在多处重合；与不同的字重叠则不能放下。</p>
        <p>· 不允许与已有诗句完全重合，也不允许整句落在某一句之内。</p>
        <p>· 横、竖按钮再点一次可以反向，让诗句从右到左或从下到上排。</p>
        <p>· 长按诗句可以拿起移动、旋转或删除；长按某个字可以“以此字接句”；长按空白处可以在此写一句。</p>
        <p>· 写诗时，点亮输入框旁的灯泡，就会按已输入的字从诗词库里列出可能的诗句，点一下即可填入。</p>
        <p>· 单指拖动盘面，双指缩放。</p>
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
    <Sheet title="新建房间" onClose={props.onClose}>
      <form onSubmit={submit}>
        <div class="field">
          <label for="rn">房间名</label>
          <input
            id="rn"
            class="input"
            value={name}
            maxLength={LIMITS.roomNameMax * 2}
            onInput={(e) => setName(e.currentTarget.value)}
            placeholder="例如：春日诗会"
            autoFocus
            required
          />
        </div>
        {error && <div class="error">{error}</div>}
        <div class="sheet-actions">
          <button type="button" class="btn" onClick={props.onClose}>
            取消
          </button>
          <button class="btn primary" disabled={busy || !name.trim()}>
            创建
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
      toast("密码已修改，其他设备需要重新登录");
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
            修改密码
          </button>
          <button class="btn block" disabled={busy} onClick={() => { setError(""); setView("recovery"); }}>
            重新生成恢复码
          </button>
          <button class="btn danger block" disabled={busy} onClick={logout}>
            退出登录
          </button>
          {error && <div class="error" role="alert">{error}</div>}
        </div>
      )}
      {view === "password" && (
        <form onSubmit={changePassword}>
          <div class="field">
            <label>原密码</label>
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
            <label>新密码（至少 8 位）</label>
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
              返回
            </button>
            <button class="btn primary" disabled={busy}>
              保存
            </button>
          </div>
        </form>
      )}
      {view === "recovery" &&
        (code ? (
          <div>
            <p class="hint">新的恢复码如下，旧恢复码已失效。请妥善保存。</p>
            <div class="recovery-code">{code}</div>
            <button class="btn primary block" onClick={props.onClose}>
              我已保存
            </button>
          </div>
        ) : (
          <form onSubmit={newRecovery}>
            <div class="field">
              <label>输入当前密码以确认</label>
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
                返回
              </button>
              <button class="btn primary" disabled={busy}>
                生成
              </button>
            </div>
          </form>
        ))}
    </Sheet>
  );
}
