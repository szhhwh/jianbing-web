import { render } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Me } from "../shared/protocol";
import { t } from "../shared/i18n";
import { api, errMsg } from "./api";
import { readHomeMode } from "./home-mode";
import { usePwaUpdate } from "./pwa-update";
import { navigate, safeNext, useLocation } from "./router";
import { Toasts } from "./ui/Toast";
import { AuthPage } from "./pages/AuthPage";
import { HomePage, type ConnectionStatus } from "./pages/HomePage";
import { GuestPage, RoomPage } from "./pages/RoomPage";
import "./styles.css";

// 阻止 iOS Safari 双指缩放整个页面
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("dblclick", (e) => e.preventDefault(), { passive: false });

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, true), [to]);
  return null;
}

function Pages({
  path,
  query,
  user,
  setUser,
}: ReturnType<typeof useLocation> & { user: Me | null; setUser: (user: Me | null) => void }) {
  const authPaths = ["/login", "/register", "/recover"];
  if (authPaths.includes(path)) {
    if (user) return <Redirect to={safeNext(query.get("next"))} />;
    return <AuthPage mode={path.slice(1) as "login" | "register" | "recover"} onAuthed={setUser} />;
  }
  if (!user) {
    const next = encodeURIComponent(path + location.search);
    return <Redirect to={`/login?next=${next}`} />;
  }
  const m = path.match(/^\/r\/([a-z0-9]+)\/?$/);
  if (m) return <RoomPage key={m[1]} roomId={m[1]} inviteCode={query.get("c")} />;
  return <Redirect to="/" />;
}

function StartPage({ status, retry }: { status: string; retry?: () => void }) {
  return (
    <main class="page start-page">
      <h1 class="brand">{t("app.name")}</h1>
      <p class="brand-sub">{t("app.subtitle")}</p>
      <div class="card start-actions">
        <button class="btn primary block" onClick={() => navigate("/guest")}>
          {t("start.guestPlay")}
        </button>
        <p class="hint">{t("start.guestHint")}</p>
        <p class="hint start-status" role="status">{status}</p>
        {retry && <button class="btn block" onClick={retry}>{t("start.retryOnline")}</button>}
      </div>
    </main>
  );
}

function App() {
  const loc = useLocation();
  const pwaUpdate = usePwaUpdate();
  const local = loc.path === "/guest" || loc.path === "/guest/";
  const guestBoard = loc.path.match(/^\/guest\/([a-z0-9-]+)\/?$/);
  const online = !local && !guestBoard;
  const [user, setUser] = useState<Me | null>();
  const [connection, setConnection] = useState<ConnectionStatus>("checking");
  const [connectionError, setConnectionError] = useState("");
  const [attempt, setAttempt] = useState(0);
  const sessionReady = useRef(false);

  useEffect(() => {
    let request: AbortController | undefined;

    function offline() {
      request?.abort();
      sessionReady.current = false;
      setConnection("offline");
    }

    async function verifySession() {
      if (!online) return;
      if (!navigator.onLine) return offline();
      request?.abort();
      const controller = new AbortController();
      request = controller;
      sessionReady.current = false;
      setConnection("checking");
      try {
        const session = await api<{ user: Me | null }>("/api/me", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (session.user === undefined) throw new Error(t("start.sessionMissingUser"));
        setUser(session.user);
        sessionReady.current = true;
        setConnection("ready");
      } catch (error) {
        if (!controller.signal.aborted) {
          setConnectionError(errMsg(error));
          setConnection("failed");
        }
      }
    }

    window.addEventListener("offline", offline);
    window.addEventListener("online", verifySession);
    if (!navigator.onLine) offline();
    else if (!sessionReady.current) void verifySession();
    return () => {
      request?.abort();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", verifySession);
    };
  }, [online, attempt]);

  const retry = () => setAttempt((n) => n + 1);
  if (guestBoard) return <GuestPage key={guestBoard[1]} boardId={guestBoard[1]} />;
  if (loc.path === "/" || local) {
    return (
      <HomePage
        user={user}
        local={local}
        connection={connection}
        connectionError={connectionError}
        onLogout={() => setUser(null)}
        onRetry={retry}
        updateState={pwaUpdate.state}
        onUpdate={pwaUpdate.apply}
      />
    );
  }

  return (
    <>
      {user !== undefined && (
        <div style={{ display: "contents" }} inert={connection !== "ready"}>
          <Pages key={user?.id} {...loc} user={user} setUser={setUser} />
        </div>
      )}
      {connection !== "ready" && (
        <div class="start-overlay">
          <StartPage
            status={connection === "checking" ? t("start.connecting") : connection === "offline" ? t("start.offline") : connectionError}
            retry={connection === "failed" ? retry : undefined}
          />
        </div>
      )}
    </>
  );
}

// PWA 从根路径启动，先恢复首页模式再挂载路由。
if (location.pathname === "/" && readHomeMode() === "local") {
  history.replaceState(history.state, "", `/guest${location.search}${location.hash}`);
}

render(
  <>
    <App />
    <Toasts />
  </>,
  document.getElementById("app")!,
);
