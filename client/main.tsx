import { render } from "preact";
import { useEffect, useState } from "preact/hooks";
import type { Me } from "../shared/protocol";
import { api } from "./api";
import { navigate, safeNext, useLocation } from "./router";
import { Toasts } from "./ui/Toast";
import { AuthPage } from "./pages/AuthPage";
import { HomePage } from "./pages/HomePage";
import { RoomPage } from "./pages/RoomPage";
import "./styles.css";

// 阻止 iOS Safari 双指缩放整个页面
document.addEventListener("gesturestart", (e) => e.preventDefault());
document.addEventListener("dblclick", (e) => e.preventDefault(), { passive: false });

// 软键盘：用 visualViewport 计算被键盘遮挡的高度
function trackKeyboard() {
  const vv = window.visualViewport;
  if (!vv) return;
  const update = () => {
    const kb = Math.max(0, window.innerHeight - vv.height - vv.offsetTop);
    document.documentElement.style.setProperty("--kb", `${Math.round(kb)}px`);
    if (document.body.classList.contains("room-mode") && window.scrollY !== 0) window.scrollTo(0, 0);
  };
  vv.addEventListener("resize", update);
  vv.addEventListener("scroll", update);
  update();
}
trackKeyboard();

if (import.meta.env.PROD && "serviceWorker" in navigator) {
  void navigator.serviceWorker.register("/sw.js").catch((error) => {
    console.warn("无法启用断网提示页", error);
  });
}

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
    return <Redirect to={`/login${path !== "/" ? `?next=${next}` : ""}`} />;
  }
  const m = path.match(/^\/r\/([a-z0-9]+)\/?$/);
  if (m) return <RoomPage key={m[1]} roomId={m[1]} inviteCode={query.get("c")} user={user} />;
  return <HomePage user={user} onLogout={() => setUser(null)} />;
}

function App() {
  const loc = useLocation();
  const [user, setUser] = useState<Me | null>();
  const [connection, setConnection] = useState<"checking" | "ready" | "offline" | "failed">("checking");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let request: AbortController | undefined;

    function offline() {
      request?.abort();
      setConnection("offline");
    }

    async function verifySession() {
      if (!navigator.onLine) return offline();
      request?.abort();
      const controller = new AbortController();
      request = controller;
      setConnection("checking");
      try {
        const session = await api<{ user: Me | null }>("/api/me", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (controller.signal.aborted) return;
        if (session.user === undefined) throw new Error("会话响应缺少用户状态");
        setUser((current) => (current === undefined ? session.user : current));
        setConnection("ready");
      } catch {
        if (!controller.signal.aborted) setConnection("failed");
      }
    }

    window.addEventListener("offline", offline);
    window.addEventListener("online", verifySession);
    void verifySession();
    return () => {
      request?.abort();
      window.removeEventListener("offline", offline);
      window.removeEventListener("online", verifySession);
    };
  }, [attempt]);

  return (
    <>
      {user !== undefined && (
        <div style={{ display: "contents" }} inert={connection !== "ready"}>
          <Pages key={user?.id} {...loc} user={user} setUser={setUser} />
        </div>
      )}
      {connection !== "ready" && (
        <div class="connection-screen">
          {connection === "checking" ? (
            <div class="loader" role="status" aria-label="正在连接">
              <span>摊</span>
              <span>煎</span>
              <span>饼</span>
            </div>
          ) : (
            <div>
              <h1 role="status">{connection === "offline" ? "网络已断开" : "暂时无法连接服务器"}</h1>
              <p>请检查网络连接，联网后才能继续游戏。</p>
              {connection === "failed" && (
                <button class="btn primary" onClick={() => setAttempt((n) => n + 1)}>
                  重试
                </button>
              )}
            </div>
          )}
        </div>
      )}
    </>
  );
}

render(
  <>
    <App />
    <Toasts />
  </>,
  document.getElementById("app")!,
);
