import { render } from "preact";
import { lazy, Suspense } from "preact/compat";
import { useEffect, useRef, useState } from "preact/hooks";
import type { Me } from "../shared/protocol";
import { t } from "../shared/i18n";
import { api, errMsg } from "./api";
import { usePwaUpdate } from "./pwa-update";
import { authDestination, finishAuth, replacePage, routes, showHome, startRouter, useRoute } from "./router";
import { Toasts } from "./ui/Toast";
import { AuthPage } from "./pages/AuthPage";
import { HomePage, type ConnectionStatus } from "./pages/HomePage";

// 房间页带着盘面和 pixi：按路由拆出主包，只有真正进入房间时才下载。
const loadRoomPage = () => import("./pages/RoomPage");
const RoomPage = lazy(() => loadRoomPage().then(({ RoomPage }) => ({ default: RoomPage })));
const GuestPage = lazy(() => loadRoomPage().then(({ GuestPage }) => ({ default: GuestPage })));
import "./styles.css";

// 阻止 iOS Safari 双指缩放整个页面
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("dblclick", (e) => e.preventDefault(), { passive: false });

function StartPage({ status, retry }: { status: string; retry?: () => void }) {
  return (
    <main class="page start-page">
      <h1 class="brand">{t("app.name")}</h1>
      <p class="brand-sub">{t("app.subtitle")}</p>
      <div class="card start-actions">
        <button class="btn primary block" onClick={() => showHome("local")}>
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
  const { route, href } = useRoute();
  const pwaUpdate = usePwaUpdate();
  const online = route.kind !== "guest-board" && !(route.kind === "home" && route.mode === "local");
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

  useEffect(() => {
    if (route.kind === "unknown") replacePage(routes.home());
    if (connection !== "ready") return;
    if (route.kind === "room" && user === null) replacePage(routes.auth("login", href));
    if (route.kind === "auth" && user) finishAuth(authDestination(route.next), href);
  }, [route, href, connection, user]);

  const retry = () => setAttempt((n) => n + 1);
  if (route.kind === "guest-board") {
    return (
      <Suspense fallback={null}>
        <GuestPage key={route.id} boardId={route.id} />
      </Suspense>
    );
  }
  if (route.kind === "home") {
    return (
      <HomePage
        user={user}
        local={route.mode === "local"}
        connection={connection}
        connectionError={connectionError}
        onUserUpdated={(updated) => setUser((current) => current?.id === updated.id ? updated : current)}
        onLogout={() => setUser(null)}
        onRetry={retry}
        updateState={pwaUpdate.state}
        onUpdate={pwaUpdate.apply}
      />
    );
  }

  return (
    <>
      <div style={{ display: "contents" }} inert={connection !== "ready"}>
        {route.kind === "room" && user && (
          <Suspense fallback={null}>
            <RoomPage key={`${user.id}:${route.id}`} roomId={route.id} inviteCode={route.invite} />
          </Suspense>
        )}
        {route.kind === "auth" && user === null && (
          <AuthPage key={href} mode={route.mode} next={route.next} onAuthed={setUser} />
        )}
      </div>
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

async function start() {
  await startRouter();
  render(
    <>
      <App />
      <Toasts />
    </>,
    document.getElementById("app")!,
  );
}

void start();
