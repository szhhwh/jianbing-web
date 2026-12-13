import { flushSync, lazy, Suspense } from "preact/compat";
import { useEffect, useLayoutEffect, useReducer, useRef, useState } from "preact/hooks";
import type { Line, RoomBoards } from "../../shared/protocol";
import { t, zhCN } from "../../shared/i18n";
import { axisOf, flipped, normalizeText, rotated, step, type Orientation } from "../../shared/rules";
import { api, ApiError, errMsg } from "../api";
import { Board, type CellInfo } from "../board/Board";
import { newLinePosition } from "../board/layout";
import type { BoardExportSnapshot } from "../board/export";
import { GUEST_BOARD_ID } from "../room/guest-board";
import { ORIENT_LABEL, OrientSeg } from "../room/OrientSeg";
import { PoemSuggest, SuggestToggle, useSuggestPref } from "../room/PoemSuggest";
import { RoomStore, reasonText } from "../room/store";
import { useBoardPreview } from "../room/useBoardPreview";
import { trackViewportOcclusion, type ViewportOcclusion } from "../room/viewport";
import { clearRoomInvite, openPanel, replacePanel, showHome, useRoute } from "../router";
import { Icon } from "../ui/Icon";
import { haptic } from "../ui/motion";
import { Sheet } from "../ui/Sheet";
import { toast } from "../ui/Toast";
// 统计、导出、设置与盘面管理只在房间内按需打开，各自成块，不进房间页首屏。
const BoardStatsPage = lazy(() => import("./BoardStatsPage").then(({ BoardStatsPage }) => ({ default: BoardStatsPage })));
const BoardExportSheet = lazy(() => import("./BoardExportSheet").then(({ BoardExportSheet }) => ({ default: BoardExportSheet })));
const RoomSettingsSheet = lazy(() => import("./RoomSettings").then(({ RoomSettingsSheet }) => ({ default: RoomSettingsSheet })));
const RoomBoardsSheet = lazy(() => import("./RoomBoardsSheet").then(({ RoomBoardsSheet }) => ({ default: RoomBoardsSheet })));

type Phase =
  | { k: "loading" }
  | { k: "join"; name: string; ownerName: string; memberCount: number }
  | { k: "error"; msg: string }
  | { k: "ready"; boardState: RoomBoards };

export function RoomPage(props: { roomId: string; inviteCode: string | null }) {
  const { roomId, inviteCode } = props;
  const [phase, setPhase] = useState<Phase>({ k: "loading" });
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController>();

  const enter = async (signal?: AbortSignal) => {
    const { boardState } = await api<{ boardState: RoomBoards }>(`/api/rooms/${roomId}`, { signal });
    if (signal?.aborted) return;
    clearRoomInvite(roomId);
    setPhase({ k: "ready", boardState });
  };

  useEffect(() => {
    const controller = new AbortController();
    request.current = controller;
    const { signal } = controller;
    (async () => {
      try {
        await enter(signal);
      } catch (e) {
        if (signal.aborted) return;
        if (e instanceof ApiError && e.status === 403 && inviteCode) {
          try {
            const p = await api(`/api/rooms/${roomId}/preview?c=${encodeURIComponent(inviteCode)}`, { signal });
            if (!signal.aborted) setPhase({ k: "join", ...p });
          } catch (e2) {
            if (!signal.aborted) setPhase({ k: "error", msg: errMsg(e2) });
          }
        } else {
          setPhase({ k: "error", msg: errMsg(e) });
        }
      }
    })();
    return () => controller.abort();
  }, [roomId]);

  async function join() {
    const signal = request.current?.signal;
    setBusy(true);
    try {
      const { warning } = await api<{ warning?: string }>(`/api/rooms/${roomId}/join`, { body: { code: inviteCode }, signal });
      if (signal?.aborted) return;
      if (warning) toast(warning, "error");
      haptic("success");
      await enter(signal);
    } catch (e) {
      if (signal?.aborted) return;
      toast(errMsg(e), "error");
      setBusy(false);
    }
  }

  if (phase.k === "loading")
    return (
      <div class="center-fill">
        <div class="loader">
          {zhCN.app.loaderChars.map((ch) => (
            <span key={ch}>{ch}</span>
          ))}
        </div>
      </div>
    );
  if (phase.k === "error")
    return (
      <div class="page">
        <div class="card join-card">
          <p style={{ fontFamily: "var(--kai)", fontSize: 20 }}>{phase.msg}</p>
          <button class="btn primary" onClick={() => showHome()}>
            {t("room.backHome")}
          </button>
        </div>
      </div>
    );
  if (phase.k === "join")
    return (
      <div class="page">
        <div class="brand">{t("app.name")}</div>
        <div class="card join-card">
          <div class="hint">{t("room.invitedYou", { name: phase.ownerName })}</div>
          <div class="room-name">「{phase.name}」</div>
          <div class="hint" style={{ marginBottom: 18 }}>
            {t("room.memberCount", { count: phase.memberCount })}
          </div>
          <div class="sheet-actions">
            <button class="btn" onClick={() => showHome()}>
              {t("room.declineJoin")}
            </button>
            <button class="btn primary" disabled={busy} onClick={join}>
              {busy ? t("room.joining") : t("room.joinRoom")}
            </button>
          </div>
        </div>
      </div>
    );
  return (
    <RoomView
      key={phase.boardState.activeBoardId}
      roomId={roomId}
      boardId={phase.boardState.activeBoardId}
      online={{
        boardState: phase.boardState,
        onBoards: (boardState) => setPhase({ k: "ready", boardState }),
      }}
    />
  );
}

export function GuestPage({ boardId }: { boardId: string }) {
  return <RoomView roomId={GUEST_BOARD_ID} boardId={boardId} />;
}

type Target =
  | { kind: "align"; x: number; y: number; ch: string; o: Orientation }
  | { kind: "edit"; lineId: string; original: string; grab: number };

const TIP_KEY = "jb:tip:select";
const BAR_GAP = 12;

function RoomView(props: {
  roomId: string;
  boardId: string;
  online?: {
    boardState: RoomBoards;
    onBoards: (state: RoomBoards) => void;
  };
}) {
  const roomRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const boardViewportRef = useRef<HTMLDivElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const selRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const measureBoardRef = useRef<() => void>();
  const [session] = useState(() => new RoomStore(props.roomId, props.boardId));
  if (props.online) session.onBoards = props.online.onBoards;
  const { preview, loading: loadingPreview } = useBoardPreview(session, props.online?.boardState);
  const store = preview ?? session;
  const boardRef = useRef<Board | null>(null);
  const [, force] = useReducer((x: number) => x + 1, 0);

  const { panel, panels, closePanel, closePanels, href } = useRoute();
  const composerOpen = !preview && panel?.kind === "composer";
  const [target, setTarget] = useState<Target | null>(null);
  const [text, setText] = useState(() => session.getDraft());
  const [orient, setOrient] = useState<Orientation>("h");
  const [inputErr, setInputErr] = useState("");
  const moreOpen = panel?.kind === "room-more";
  const statsPanel = panels.find(item => item.kind === "board-stats");
  const statsOpen = session.status !== "ended" && statsPanel?.boardId === store.boardId && store.synced;
  const statsOpenRef = useRef(statsOpen);
  statsOpenRef.current = statsOpen;
  useEffect(() => {
    if (statsPanel && !loadingPreview && statsPanel.boardId !== store.boardId) closePanels();
  }, [statsPanel, loadingPreview, store.boardId]);
  const exportSnapshot = useRef<BoardExportSnapshot | null>(null);
  const [suggestOn, setSuggestOn] = useSuggestPref();
  const [hideSuggestFor, setHideSuggestFor] = useState("");
  const composerOpenRef = useRef(false);
  composerOpenRef.current = composerOpen;
  const closePanelRef = useRef(closePanel);
  closePanelRef.current = closePanel;
  const targetRef = useRef<Target | null>(null);
  targetRef.current = target;

  useEffect(() => {
    document.body.classList.add("room-mode");
    session.onToast = toast;
    const unsub = session.subscribe(() => force(0));
    const unsubLine = session.onLine((event) => {
      if (!event.settle || event.prev) return;
      try {
        if (localStorage.getItem(TIP_KEY)) return;
        localStorage.setItem(TIP_KEY, "1");
        setTimeout(() => toast(t("room.tapLineTip")), 700);
      } catch {
        // 无法保存提示状态时跳过。
      }
    });
    session.connect();
    const wake = () => document.visibilityState === "visible" && session.wake();
    const pause = () => session.pause();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("offline", pause);
    window.addEventListener("focus", wake);
    return () => {
      unsub();
      unsubLine();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", pause);
      window.removeEventListener("focus", wake);
      session.dispose();
      document.body.classList.remove("room-mode");
    };
  }, [session]);

  useLayoutEffect(() => {
    const roomElement = roomRef.current!;
    const composer = composerRef.current!;
    const topBar = topRef.current!;
    const board = new Board(boardViewportRef.current!, store, {
      onTap: (info) => handleTap(info),
      onFrame: () => positionBars(),
    });
    boardRef.current = board;
    let occlusion: ViewportOcclusion = { top: 0, bottom: 0 };
    const keepPendingVisible = () => {
      if (statsOpenRef.current) return;
      const height = barRef.current?.offsetHeight ?? 0;
      board.ensurePendingVisible(height ? height + BAR_GAP : 0);
    };
    const measure = () => {
      const bounds = roomElement.getBoundingClientRect();
      const controls = composer.firstElementChild as HTMLElement | null;
      const composerTop = controls ? composer.getBoundingClientRect().top + controls.offsetTop : composer.getBoundingClientRect().bottom;
      board.insets.top = Math.max(occlusion.top, topBar.getBoundingClientRect().bottom - bounds.top);
      board.insets.bottom = Math.max(occlusion.bottom, bounds.bottom - composerTop);
      if (!composerOpenRef.current && !store.dragging && store.pending) keepPendingVisible();
      positionBars();
    };
    measureBoardRef.current = measure;
    const stopTrackingViewport = trackViewportOcclusion(roomElement, composer, (next) => {
      occlusion = next;
      measure();
    });
    const layout = new ResizeObserver(measure);
    layout.observe(topBar);
    layout.observe(composer);
    store.onFirstSync = () => {
      measure();
      if (!board.hasSavedCam) board.fitAll(!!store.size);
      if (store.pending) keepPendingVisible();
    };
    if (store.synced) store.onFirstSync();
    const unsubscribe = preview?.subscribe(() => force(0));
    return () => {
      stopTrackingViewport?.();
      layout.disconnect();
      measureBoardRef.current = undefined;
      unsubscribe?.();
      store.onFirstSync = () => {};
      board.destroy();
      boardRef.current = null;
    };
  }, [store]);

  /** 浮动操作条跟随诗句位置 */
  function positionBars() {
    const board = boardRef.current;
    if (!board) return;
    const place = (el: HTMLElement | null, r: { left: number; top: number; right: number; bottom: number } | null, prefer: "below" | "above") => {
      if (!el) return;
      if (!r) {
        el.style.visibility = "hidden";
        return;
      }
      const bw = el.offsetWidth;
      const bh = el.offsetHeight;
      const gap = BAR_GAP;
      let x = (r.left + r.right) / 2 - bw / 2;
      x = Math.max(8, Math.min(board.w - bw - 8, x));
      const below = r.bottom + gap;
      const above = r.top - gap - bh;
      const fitsBelow = below + bh <= board.h - board.insets.bottom;
      const fitsAbove = above >= board.insets.top + 6;
      let y = prefer === "below" ? (fitsBelow || !fitsAbove ? below : above) : fitsAbove || !fitsBelow ? above : below;
      y = Math.max(board.insets.top + 6, Math.min(board.h - board.insets.bottom - bh - 8, y));
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      el.style.visibility = "visible";
    };
    const p = store.pending;
    place(barRef.current, p && !store.dragging ? board.rectOf(p) : null, "below");
    const sel = store.selected ? store.lines.get(store.selected.lineId) : null;
    place(selRef.current, sel && !p ? board.rectOf(sel) : null, "above");
  }

  useEffect(() => positionBars());

  function openComposer(nextTarget: Target | null) {
    if (!store.canPlace) {
      toast(t("room.roomLocked"), "error");
      return;
    }
    // iOS 需要在触发输入的同一次用户手势中聚焦，才能唤起键盘。
    flushSync(() => {
      setHideSuggestFor(nextTarget?.kind === "edit" ? nextTarget.original : "");
      if (nextTarget?.kind === "edit") {
        setText(nextTarget.original);
      } else if (targetRef.current?.kind === "edit") {
        setText(store.getDraft());
      }
      setTarget(nextTarget);
      setInputErr("");
      if (!composerOpenRef.current) openPanel({ kind: "composer" });
      store.clearSelection();
    });
    inputRef.current?.focus({ preventScroll: true });
    if (nextTarget?.kind === "edit") inputRef.current?.select();
    if (nextTarget?.kind === "align") boardRef.current?.focusCell(nextTarget.x, nextTarget.y);
  }

  function closeComposer() {
    closePanelRef.current();
  }

  useLayoutEffect(() => {
    measureBoardRef.current?.();
    if (composerOpen) return;
    if (targetRef.current?.kind === "edit") setText(store.getDraft());
    setTarget(null);
    setInputErr("");
  }, [composerOpen]);

  function selectAt(info: CellInfo) {
    const cur = store.selected;
    let line = info.lines[0];
    const i = cur && cur.x === info.x && cur.y === info.y ? info.lines.findIndex((l) => l.id === cur.lineId) : -1;
    // 再次轻点共用格：在经过此格的各句之间轮换
    if (info.lines.length > 1 && i >= 0) line = info.lines[(i + 1) % info.lines.length];
    store.select(line.id, info.x, info.y);
  }

  function handleTap(info: CellInfo) {
    if (composerOpenRef.current) {
      closeComposer();
      return;
    }
    if (store.pending) return;
    if (info.lines.length) selectAt(info);
    else store.clearSelection();
  }

  const normalized = composerOpen ? normalizeText(text) : null;
  const editingId = target?.kind === "edit" ? target.lineId : undefined;
  const existingCount = normalized?.ok ? store.countText(normalized.text, editingId) : 0;
  const duplicateBlocked = store.deduplicateLines && existingCount > 0;

  function generate() {
    if (!store.canPlace) {
      setInputErr(t("room.roomLocked"));
      return;
    }
    const norm = normalized;
    if (!norm || duplicateBlocked) return;
    if (!norm.ok) {
      setInputErr(norm.error);
      haptic("error");
      return;
    }
    const board = boardRef.current!;
    if (target?.kind === "edit") {
      const line = store.lines.get(target.lineId);
      if (!line) {
        setInputErr(t("room.lineNotFound"));
        return;
      }
      if (norm.text === line.text) {
        setInputErr(t("room.textUnchanged"));
        return;
      }
      if (store.pending) {
        setInputErr(t("room.finishPendingFirst"));
        return;
      }
      store.pickUp(line, target.grab, { text: norm.text });
      setText(store.getDraft());
      closeComposerAfterGenerate();
      return;
    }
    if (store.pending) {
      setInputErr(t("room.finishPendingFirst"));
      return;
    }
    const n = norm.chars.length;
    if (target?.kind === "align") {
      const indices = norm.chars.flatMap((c, i) => (c === target.ch ? [i] : []));
      if (indices.length === 0) {
        setInputErr(t("room.missingAlignChar", { ch: target.ch }));
        haptic("error");
        return;
      }
      const idx = indices[0];
      const [dx, dy] = step(target.o);
      store.createPending({
        text: norm.text,
        o: target.o,
        x: target.x - dx * idx,
        y: target.y - dy * idx,
        grab: idx,
        align: { x: target.x, y: target.y, ch: target.ch, indices, i: 0 },
      });
    } else {
      const position = newLinePosition(board.centerCell(), n, orient, store.size);
      store.createPending({ text: norm.text, o: orient, ...position });
    }
    setText("");
    store.setDraft("");
    closeComposerAfterGenerate();
  }

  function closeComposerAfterGenerate() {
    inputRef.current?.blur();
    closeComposer();
  }

  function cancelPending() {
    const t = store.cancelPending();
    if (t) {
      setText(t);
      store.setDraft(t);
    }
  }

  async function deleteLine(line: Line) {
    if (!(await store.deleteLine(line))) return;
    toast(t("room.deletedLineToast", { text: line.text }), "info", {
      label: t("room.undo"),
      run: () => {
        const top = store.undoStack[store.undoStack.length - 1];
        if (top?.lineId === line.id && top.kind === "delete") store.undo();
        else toast(t("room.deletingWaitUndo"));
      },
    });
  }

  const p = store.pending;
  const check = store.pendingCheck;
  const room = session.room;
  const boardName = props.online?.boardState.boards.find((board) => board.id === store.boardId)?.name;
  const exportTitle = store.guest ? store.guestBoardName : boardName;
  const canExport = !loadingPreview && store.synced && !!exportTitle && store.lines.size > 0;
  const onlineCount = session.online.size;
  const status = session.status;
  if (panel?.kind !== "board-export") exportSnapshot.current = null;
  else if (!exportSnapshot.current && canExport && exportTitle) {
    exportSnapshot.current = { title: exportTitle, lines: [...store.lines.values()], date: Date.now() };
  }
  const visibleExport = status !== "ended" && panel?.kind === "board-export" ? exportSnapshot.current : null;
  const connecting = status === "connecting" || status === "reconnecting";
  const storageFailed = status === "storage-error";
  const selLine = store.selected ? store.lines.get(store.selected.lineId) : undefined;
  const selCh = store.selected ? store.grid.get(`${store.selected.x},${store.selected.y}`)?.ch : undefined;
  const settings = status !== "ended" && room && (panel?.kind === "room-settings" || panel?.kind === "room-delete");
  const boardsOpen = !!props.online && status === "open" && panels.some((item) => item.kind === "room-boards")
    && (!preview || loadingPreview || panel?.kind === "room-boards");
  const backToList = () => showHome(store.guest ? "local" : "online", href);
  const fitButton = (
    <button class="icon-btn" aria-label={t("room.fitAll")} onClick={() => boardRef.current?.fitAll()}>
      <Icon name="fit" />
    </button>
  );

  const roomView = (
    <div class="room" ref={roomRef}
      inert={connecting || storageFailed || (status === "open" && moreOpen) || statsOpen || !!visibleExport || !!settings || boardsOpen}>
      <div ref={boardViewportRef} class="board-surface" />

      <div class={store.guest ? "topbar" : "topbar online-topbar"} ref={topRef}>
        <button class="icon-btn" aria-label={t("common.back")} onClick={backToList}>
          <Icon name="back" />
        </button>
        {store.guest ? (
          <div class="room-title">
            <div class="t">{store.guestBoardName}</div>
            <div class="s">
              {store.size ? `${t("boards.dimensions", store.size)} · ${t("common.lineCount", { count: store.lines.size })}`
                : t("room.guestSubtitle", { count: store.lines.size })}
            </div>
          </div>
        ) : (
          <div class="room-title">
            <div class="room-heading">
              <span class="t" title={room?.name}>{room?.name ?? "　"}</span>
              <span class="room-divider" aria-hidden="true">/</span>
              <button
                class="board-switch"
                title={boardName}
                aria-haspopup="dialog"
                aria-label={boardName ? t("room.switchBoardAria", { name: boardName }) : t("boards.roomBoardsTitle")}
                onClick={() => {
                  if (composerOpen) replacePanel({ kind: "room-boards" });
                  else openPanel({ kind: "room-boards" });
                }}
              >
                <span class="board-name">{boardName}</span>
                <Icon name="chevronDown" size="xs" class="board-name-caret" />
              </button>
            </div>
            <div class="s room-stats">
              {status === "open" ? (
                <>
                  {preview || room?.locked ? (
                    <span class="stat-lock">
                      <Icon name="lock" size="xs" />
                      {preview ? t("boards.readOnly") : t("room.lockedBadge")}
                    </span>
                  ) : (
                    <span>
                      <span key={`on-${onlineCount}`} class="bump">{onlineCount}</span>
                      {t("room.onlineMembersSuffix")}
                    </span>
                  )}
                  <span>·</span>
                  <span>
                    <span key={`n-${store.lines.size}`} class="bump">{store.lines.size}</span>
                    {t("room.onlineLinesSuffix")}
                  </span>
                </>
              ) : t("room.connectingStatus")}
            </div>
          </div>
        )}
        {(store.guest || store.canPlace) && (
          <>
            <button
              class="icon-btn spin-ccw"
              aria-label={t("room.undo")}
              disabled={!store.undoStack.length || !store.connected || store.busy}
              onClick={() => store.undo()}
            >
              <Icon name="undo" />
            </button>
            <button
              class="icon-btn spin-cw"
              aria-label={t("room.redo")}
              disabled={!store.redoStack.length || !store.connected || store.busy}
              onClick={() => store.redo()}
            >
              <Icon name="redo" />
            </button>
          </>
        )}
        {store.guest && fitButton}
        <button class="icon-btn" aria-label={t("room.more")} aria-haspopup="dialog" onClick={() => {
          if (composerOpen) replacePanel({ kind: "room-more" });
          else openPanel({ kind: "room-more" });
        }}>
          <Icon name="more" />
        </button>
      </div>

      {store.synced && store.lines.size === 0 && !p && !store.size && (
        <div class="empty-hint">
          <div class="big">{t("room.emptyTitle")}</div>
          {store.canPlace && t("room.emptyHint")}
        </div>
      )}

      <div class="zoom-ctrl" hidden={!store.guest && composerOpen}>
        {!store.guest && fitButton}
        <button aria-label={t("room.zoomIn")} onClick={() => boardRef.current?.zoomBy(1.35, undefined, undefined, true)}>
          <Icon name="plus" />
        </button>
        <button aria-label={t("room.zoomOut")} onClick={() => boardRef.current?.zoomBy(1 / 1.35, undefined, undefined, true)}>
          <Icon name="minus" />
        </button>
      </div>

      {p && (
        <div class="float-bar" ref={barRef} style={{ visibility: "hidden" }}>
          <div class="bar-inner pending-bar" key={`${p.text}|${p.sourceId ?? ""}`}>
            {p.status === "submit" ? (
              <button disabled>
                <span class="spinner light" /> {t("room.placing")}
              </button>
            ) : (
              <>
                <button class="bar-icon" aria-label={t("common.cancel")} onClick={cancelPending}>
                  <Icon name="close" />
                </button>
                <OrientSeg o={p.o} dark onPick={(a) => store.orientPending(a)} />
                {p.align && p.align.indices.length > 1 && (
                  <button onClick={() => store.cycleAlign()}>{t("room.cycleAlign", { ch: p.align.ch })}</button>
                )}
                <button
                  key={check?.ok ? "ok" : "bad"}
                  class={`go ${check && !check.ok ? "bad" : "ready"}`}
                  onClick={() => store.commitPending()}
                >
                  {check && !check.ok ? reasonText(check.reason!) : (
                    <>
                      <Icon name="check" size="sm" />
                      {p.sourceId ? t("room.placeHere") : t("room.placeLine")}
                    </>
                  )}
                </button>
              </>
            )}
          </div>
        </div>
      )}

      {selLine && !p && (
        <div class="float-bar" ref={selRef} style={{ visibility: "hidden" }}>
          <div class="bar-inner sel-bar" key={selLine.id}>
            <div class="sel-head">
              <b>{selLine.text}</b>
              <span>
                {session.memberName(selLine.authorId)} · {ORIENT_LABEL[selLine.o]}
              </span>
            </div>
            <div class="sel-actions">
              {store.canEditLine(selLine) && (
                <>
                  <button
                    onClick={() => {
                      store.pickUp(selLine, store.indexInLine(selLine, store.selected!.x, store.selected!.y));
                    }}
                  >
                    <Icon name="move" />{t("room.move")}
                  </button>
                  <button
                    onClick={() =>
                      store.pickUp(selLine, store.indexInLine(selLine, store.selected!.x, store.selected!.y), {
                        rotate: true,
                      })
                    }
                  >
                    <Icon name="rotate" />{axisOf(selLine.o) === "h" ? t("room.rotateToV") : t("room.rotateToH")}
                  </button>
                  <button
                    onClick={() =>
                      openComposer({
                        kind: "edit",
                        lineId: selLine.id,
                        original: selLine.text,
                        grab: store.indexInLine(selLine, store.selected!.x, store.selected!.y),
                      })
                    }
                  >
                    <Icon name="edit" />{t("room.editText")}
                  </button>
                  <button class="danger" onClick={() => deleteLine(selLine)}>
                    <Icon name="trash" />{t("common.delete")}
                  </button>
                </>
              )}
              {selCh && store.canPlace && (
                <button
                  onClick={() => {
                    const lines = store.linesAt(store.selected!.x, store.selected!.y);
                    const hasH = lines.some((l) => axisOf(l.o) === "h");
                    const hasV = lines.some((l) => axisOf(l.o) === "v");
                    const o: Orientation = hasH && !hasV ? "v" : hasV && !hasH ? "h" : orient;
                    openComposer({ kind: "align", x: store.selected!.x, y: store.selected!.y, ch: selCh, o });
                  }}
                >
                  <i class="sel-char">{selCh}</i>{t("room.alignChar")}
                </button>
              )}
            </div>
            {!preview && !store.canEditLine(selLine) && (
              <div class="sel-note">
                {room?.locked && store.me?.role !== "owner" ? t("room.lockedNote") : t("room.onlyOwnerOrAuthorNote")}
              </div>
            )}
          </div>
        </div>
      )}

      <div class="composer" ref={composerRef}>
        {preview ? (
          <div class="composer-pill preview-bar">
            <Icon name="lock" size="sm" />
            {t("boards.readOnly")}
            {store.size && <span class="hint">{t("boards.dimensions", store.size)}</span>}
            <button class="btn small" onClick={closePanels}>{t("boards.returnToActive")}</button>
          </div>
        ) : composerOpen ? (
          <div class="composer-panel" key="panel">
            {target && (
              <div class="composer-target">
                {target.kind === "align"
                  ? t("room.targetAlign", { ch: target.ch })
                  : t("room.targetEdit", { original: target.original })}
                {target.kind === "align" && (
                  <button
                    class="composer-target-clear"
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => setTarget(null)}
                    aria-label={t("room.clearTarget")}
                  >
                    <Icon name="close" size="sm" />
                  </button>
                )}
              </div>
            )}
            {suggestOn && (
              <PoemSuggest
                guest={store.guest}
                text={text}
                must={target?.kind === "align" ? target.ch : null}
                hideFor={hideSuggestFor}
                onPick={(t) => {
                  setText(t);
                  setHideSuggestFor(t);
                  if (target?.kind !== "edit") store.setDraft(t);
                  setInputErr("");
                  inputRef.current?.focus({ preventScroll: true });
                }}
              />
            )}
            {inputErr && <div class="error" role="alert">{inputErr}</div>}
            <div class="composer-controls" key="controls">
              <div class="composer-row">
                <input
                  ref={inputRef}
                  class={`input ${inputErr ? "shake" : ""}`}
                  value={text}
                  enterKeyHint="done"
                  autocomplete="off"
                  placeholder={target?.kind === "align" ? t("room.placeholderAlign", { ch: target.ch }) : t("room.placeholderWrite")}
                  onInput={(e) => {
                    setText(e.currentTarget.value);
                    if (target?.kind !== "edit") store.setDraft(e.currentTarget.value);
                    setInputErr("");
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" && !e.isComposing && e.keyCode !== 229) {
                      e.preventDefault();
                      generate();
                    }
                  }}
                />
                <SuggestToggle on={suggestOn} onChange={setSuggestOn} />
                {!target && (
                  <OrientSeg
                    o={orient}
                    onPick={(a) => {
                      haptic("light");
                      setOrient(axisOf(orient) === a ? flipped(orient) : rotated(orient));
                    }}
                  />
                )}
              </div>
              <div class="composer-foot">
                <button class="btn small ghost" onPointerDown={(e) => e.preventDefault()} onClick={closeComposer}>
                  {t("room.collapse")}
                </button>
                <span role="status" class={`composer-count${duplicateBlocked ? " blocked" : ""}`}>
                  {duplicateBlocked ? reasonText("DUPLICATE_TEXT")
                    : existingCount > 0 ? t("room.existingLines", { count: existingCount }) : ""}
                </span>
                <button class="btn small primary" onPointerDown={(e) => e.preventDefault()} onClick={generate} disabled={!text.trim() || duplicateBlocked}>
                  {target?.kind === "edit" ? t("room.previewEdit") : t("room.generateTiles")}
                </button>
              </div>
            </div>
          </div>
        ) : (
          !p && (
            <button class="composer-pill" key="pill" onClick={() => openComposer(null)}>
              {store.canPlace || !room ? (
                <>
                  <Icon name="write" />
                  {t("room.writePoemBtn")}
                </>
              ) : (
                <>
                  <Icon name="lock" />
                  {t("room.roomLockedBtn")}
                </>
              )}
            </button>
          )
        )}
      </div>

      {status === "ended" && (
        <div class="ended">
          <div>
            {session.endReason === "deleted"
              ? t("room.endedDeleted")
              : session.endReason === "kicked"
                ? t("room.endedKicked")
                : t("room.endedNotMember")}
          </div>
          <button class="btn primary" onClick={backToList}>
            {t("room.backHome")}
          </button>
        </div>
      )}

    </div>
  );

  return (
    <>
      {roomView}
      {statsOpen && (
        <Suspense fallback={null}>
          <BoardStatsPage store={store} session={session} boardRef={boardRef} />
        </Suspense>
      )}
      {settings && (
        <Suspense fallback={null}>
          <RoomSettingsSheet store={session} />
        </Suspense>
      )}
      {props.online && boardsOpen && (
        <Suspense fallback={null}>
          <RoomBoardsSheet
            roomId={store.roomId}
            state={props.online.boardState}
            owner={session.me?.role === "owner"}
            activeLineCount={session.lines.size}
            activeEditedAt={session.lastBoardEditAt}
            previewId={preview?.boardId}
            loadingPreview={loadingPreview}
          />
        </Suspense>
      )}
      {moreOpen && status === "open" && (
        <Sheet title={t("room.more")} onClose={closePanel}>
          <button class="btn block" disabled={loadingPreview || !store.synced}
            onClick={() => replacePanel({ kind: "board-stats", boardId: store.boardId })}>
            <Icon name="chart" size="sm" />
            {t("stats.title")}
          </button>
          <button class="btn block room-more-item" disabled={!canExport} onClick={() => {
            if (!canExport || !exportTitle) return;
            replacePanel({ kind: "board-export" });
          }}>
            <Icon name="image" size="sm" />
            {t("room.exportBoard")}
          </button>
          {!canExport && <p class="hint">{t("room.exportEmptyHint")}</p>}
          {!store.guest && room && (
            <button class="btn block room-more-item" onClick={() => {
              replacePanel({ kind: "room-settings" });
            }}>
              <Icon name="settings" size="sm" />
              {t("room.roomSettings")}
            </button>
          )}
        </Sheet>
      )}
      {visibleExport && (
        <Suspense fallback={null}>
          <BoardExportSheet snapshot={visibleExport} onClose={closePanel} />
        </Suspense>
      )}
      {!visibleExport && (connecting || storageFailed) && (
        <div class="connection-screen">
          <div>
            {storageFailed ? (
              <p role="alert">{store.storageError}</p>
            ) : session.connectionError ? (
              <p role="alert">{session.connectionError}</p>
            ) : (
              <p role="status">
                <span class="spinner" /> {store.guest ? t("room.readingLocalBoard") : store.synced ? t("room.reconnectingRoom") : t("room.connectingRoom")}
              </p>
            )}
            {storageFailed && (
              <button class="btn primary" onClick={() => store.connect()}>
                {t("room.reloadBoard")}
              </button>
            )}{" "}
            {session.connectionError && (
              <button class="btn primary" onClick={() => session.connect()}>
                {t("start.retryOnline")}
              </button>
            )}{" "}
            <button class="btn" onClick={backToList}>
              {store.guest ? t("room.backToLocalBoards") : t("room.backHome")}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
