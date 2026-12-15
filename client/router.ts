import { useSyncExternalStore } from "preact/compat";
import { readHomeMode, type HomeMode } from "./home-mode";

export type AuthMode = "login" | "register" | "recover";
type Route =
  | { kind: "home"; mode: HomeMode }
  | { kind: "auth"; mode: AuthMode; next: string | null }
  | { kind: "room"; id: string; invite: string | null }
  | { kind: "guest-board"; id: string }
  | { kind: "unknown" };

type Panel =
  | { kind: "board-stats"; boardId: string }
  | { kind: "board-locate"; lineId: string; fromCatalog: boolean }
  | { kind: "board-preview"; id: string; activeBoardId: string }
  | { kind: "board-action"; id: string; action: "settings" | "delete" }
  | { kind: "account" | "account-username" | "account-password" | "account-recovery" | "new-room" | "new-local-board"
      | "local-manage" | "room-boards" | "room-manage" | "new-room-board" | "room-more" | "room-settings"
      | "room-delete" | "board-export" | "composer" };

// 一个父页面或界面层对应一条历史记录。界面层沿用页面地址。
type Entry = { parents: string[]; panels: Panel[] };

export const routes = {
  home: (mode: HomeMode = "online") => mode === "local" ? "/guest" : "/",
  room: (id: string) => `/r/${id}`,
  guestBoard: (id: string) => `/guest/${id}`,
  auth: (mode: AuthMode, next?: string | null) => `/${mode}${next ? `?${new URLSearchParams({ next })}` : ""}`,
};

function matchRoute(url: URL): Route {
  const { pathname, searchParams } = url;
  if (pathname === "/") return { kind: "home", mode: "online" };
  if (pathname === "/guest" || pathname === "/guest/") return { kind: "home", mode: "local" };
  if (pathname === "/login" || pathname === "/register" || pathname === "/recover") {
    return { kind: "auth", mode: pathname.slice(1) as AuthMode, next: searchParams.get("next") };
  }
  const room = pathname.match(/^\/r\/([a-z0-9]+)\/?$/);
  if (room) return { kind: "room", id: room[1], invite: searchParams.get("c") };
  const board = pathname.match(/^\/guest\/([a-z0-9-]+)\/?$/);
  if (board) return { kind: "guest-board", id: board[1] };
  return { kind: "unknown" };
}

export function authDestination(next: string | null) {
  if (!next?.startsWith("/") || /[/\\]/.test(next[1] ?? "") || /[\t\r\n]/.test(next)) return routes.home();
  const url = new URL(next, location.origin);
  if (url.origin !== location.origin) return routes.home();
  const route = matchRoute(url);
  if (route.kind === "room" || route.kind === "home" || route.kind === "guest-board") {
    return url.pathname + url.search + url.hash;
  }
  return routes.home();
}

const listeners = new Set<() => void>();
const emptyEntry: Entry = { parents: [], panels: [] };
let snapshot: ReturnType<typeof read> & { returningToPanel: boolean };
let afterPop: (() => void) | undefined;

function read() {
  const url = new URL(location.href);
  const entry = (history.state?.jianbing as Entry | undefined) ?? emptyEntry;
  return { href: url.pathname + url.search + url.hash, route: matchRoute(url), entry };
}

function publish() {
  const next = read();
  const depth = next.entry.panels.length;
  snapshot = {
    ...next,
    returningToPanel: next.href === snapshot.href && depth > 0 && depth < snapshot.entry.panels.length,
  };
  for (const listener of listeners) listener();
}

function write(method: "pushState" | "replaceState", href: string, entry: Entry) {
  history[method]({ jianbing: entry }, "", href);
  publish();
}

export function startRouter() {
  if (!history.state?.jianbing) {
    const href = location.pathname === "/" ? routes.home(readHomeMode()) + location.search + location.hash : location.href;
    history.replaceState({ jianbing: emptyEntry }, "", href);
  }
  snapshot = { ...read(), returningToPanel: false };
  window.addEventListener("popstate", () => {
    const finish = afterPop;
    afterPop = undefined;
    if (finish) finish();
    else publish();
  });
  // 刷新恢复页面本身。等待 popstate 后再挂载，避免启动请求和用户操作抢在回退之前。
  const { panels } = snapshot.entry;
  if (!panels.length) return;
  return new Promise<void>((resolve) => pop(panels.length, () => {
    publish();
    resolve();
  }));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

function pop(count: number, finish = publish) {
  if (afterPop) return;
  afterPop = finish;
  history.go(-count);
}

export function useRoute() {
  const current = useSyncExternalStore(subscribe, () => snapshot);
  const { panels } = current.entry;
  return {
    href: current.href,
    route: current.route,
    panels,
    panel: panels.at(-1),
    returningToPanel: current.returningToPanel,
    closePanel: () => {
      if (snapshot === current && panels.length) pop(1);
    },
    closePanels: () => {
      if (snapshot === current && panels.length) pop(panels.length);
    },
    closePanelsFrom: (kind: Panel["kind"]) => {
      const index = panels.findLastIndex(item => item.kind === kind);
      if (snapshot === current && index >= 0) pop(panels.length - index);
    },
    replacePanelWithPage: (href: string) => {
      if (snapshot !== current || afterPop || panels.length !== 1) return;
      write("replaceState", href, { parents: [...current.entry.parents, current.href], panels: [] });
    },
  };
}

export function openPanel(panel: Panel, options?: { replaceExisting?: boolean }) {
  if (afterPop) return;
  const { href, entry } = snapshot;
  const index = options?.replaceExisting ? entry.panels.findIndex((item) => item.kind === panel.kind) : -1;
  const panels = index < 0 ? entry.panels : entry.panels.slice(0, index);
  const push = () => write("pushState", href, { ...entry, panels: [...panels, panel] });
  if (index < 0) push();
  else pop(entry.panels.length - index, push);
}

export function replacePanel(panel: Panel) {
  if (afterPop) return;
  const { href, entry } = snapshot;
  if (!entry.panels.length) return;
  write("replaceState", href, { ...entry, panels: [...entry.panels.slice(0, -1), panel] });
}

export function openPage(href: string) {
  if (afterPop || snapshot.href === href) return;
  const { entry } = snapshot;
  if (entry.panels.length) return;
  write("pushState", href, { parents: [...entry.parents, snapshot.href], panels: [] });
}

export function replacePage(href: string) {
  if (afterPop || snapshot.href === href) return;
  write("replaceState", href, { parents: snapshot.entry.parents, panels: [] });
}

export function finishAuth(href: string, from: string) {
  if (snapshot.href !== from || snapshot.route.kind !== "auth" || afterPop) return;
  const destination = matchRoute(new URL(href, location.origin));
  if (destination.kind === "home") {
    showHome(destination.mode, from);
    return;
  }
  const { parents } = snapshot.entry;
  const firstAuth = parents.findIndex((parent) => matchRoute(new URL(parent, location.origin)).kind === "auth");
  if (firstAuth < 0) replacePage(href);
  else pop(parents.length - firstAuth, () => write("replaceState", href, { parents: parents.slice(0, firstAuth), panels: [] }));
}

export function openAuth(href: string) {
  if (afterPop || snapshot.href === href) return;
  const { route, entry } = snapshot;
  const to = matchRoute(new URL(href, location.origin));
  if (route.kind === "auth" && route.mode !== "login" && to.kind === "auth" && to.mode === "login") {
    const parent = entry.parents.at(-1);
    const previous = parent && matchRoute(new URL(parent, location.origin));
    if (previous && previous.kind === "auth" && previous.mode === "login" && previous.next === to.next) pop(1);
    else replacePage(href);
  } else openPage(href);
}

// 深链没有应用内父页面时，复用最初的历史位置显示首页。
export function showHome(mode: HomeMode = "online", from = snapshot.href) {
  if (afterPop || snapshot.href !== from) return;
  const { parents, panels } = snapshot.entry;
  const index = parents.findLastIndex((parent) => matchRoute(new URL(parent, location.origin)).kind === "home");
  const href = routes.home(mode);
  const arrive = () => {
    const { route, entry } = read();
    if (route.kind === "home" && route.mode === mode) publish();
    else write("replaceState", href, entry);
  };
  if (index >= 0) pop(parents.length - index + panels.length, arrive);
  else if (panels.length) pop(panels.length, arrive);
  else arrive();
}

export function clearRoomInvite(id: string) {
  const { route, entry } = snapshot;
  if (afterPop || route.kind !== "room" || route.id !== id || !location.search) return;
  write("replaceState", routes.room(id), entry);
}
