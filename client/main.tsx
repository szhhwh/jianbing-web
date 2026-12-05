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

function Redirect({ to }: { to: string }) {
  useEffect(() => navigate(to, true), [to]);
  return null;
}

function App() {
  const loc = useLocation();
  const [user, setUser] = useState<Me | null | undefined>(undefined);

  useEffect(() => {
    api<{ user: Me | null }>("/api/me")
      .then((r) => setUser(r.user))
      .catch(() => setUser(null));
  }, []);

  if (user === undefined)
    return (
      <div class="center-fill">
        <div class="loader">
          <span>摊</span>
          <span>煎</span>
          <span>饼</span>
        </div>
      </div>
    );

  const path = loc.path;
  const authPaths = ["/login", "/register", "/recover"];
  if (authPaths.includes(path)) {
    if (user) return <Redirect to={safeNext(loc.query.get("next"))} />;
    return <AuthPage mode={path.slice(1) as "login" | "register" | "recover"} onAuthed={setUser} />;
  }
  if (!user) {
    const next = encodeURIComponent(path + location.search);
    return <Redirect to={`/login${path !== "/" ? `?next=${next}` : ""}`} />;
  }
  const m = path.match(/^\/r\/([a-z0-9]+)\/?$/);
  if (m) return <RoomPage key={m[1]} roomId={m[1]} inviteCode={loc.query.get("c")} user={user} />;
  return <HomePage user={user} onLogout={() => setUser(null)} />;
}

render(
  <>
    <App />
    <Toasts />
  </>,
  document.getElementById("app")!,
);
