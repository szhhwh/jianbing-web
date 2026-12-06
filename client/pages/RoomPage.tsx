import { flushSync } from "preact/compat";
import { useEffect, useReducer, useRef, useState } from "preact/hooks";
import type { Line, RoomBoards } from "../../shared/protocol";
import { axisOf, flipped, normalizeText, rotated, step, type Orientation } from "../../shared/rules";
import { api, ApiError, errMsg } from "../api";
import { Board, type CellInfo } from "../board/Board";
import type { BoardExportSnapshot } from "../board/export";
import { GUEST_BOARD_ID } from "../room/guest-board";
import { ORIENT_LABEL, OrientSeg } from "../room/OrientSeg";
import { PoemSuggest, SuggestToggle, useSuggestPref } from "../room/PoemSuggest";
import { RoomStore, reasonText } from "../room/store";
import { trackViewportOcclusion } from "../room/viewport";
import { navigate } from "../router";
import { Icon } from "../ui/Icon";
import { haptic } from "../ui/motion";
import { Sheet } from "../ui/Sheet";
import { toast } from "../ui/Toast";
import { BoardExportSheet } from "./BoardExportSheet";
import { RoomSettingsSheet } from "./RoomSettings";
import { RoomBoardsSheet } from "./RoomBoardsSheet";

type Phase =
  | { k: "loading" }
  | { k: "join"; name: string; ownerName: string; memberCount: number }
  | { k: "error"; msg: string }
  | { k: "ready"; boardState: RoomBoards };

type BoardsPanel = "closed" | "list" | "manage";

export function RoomPage(props: { roomId: string; inviteCode: string | null }) {
  const { roomId, inviteCode } = props;
  const [phase, setPhase] = useState<Phase>({ k: "loading" });
  const [busy, setBusy] = useState(false);
  const [boardsPanel, setBoardsPanel] = useState<BoardsPanel>("closed");

  const enter = async () => {
    const { boardState } = await api<{ boardState: RoomBoards }>(`/api/rooms/${roomId}`);
    if (location.search) history.replaceState(null, "", `/r/${roomId}`);
    setPhase({ k: "ready", boardState });
  };

  useEffect(() => {
    (async () => {
      try {
        await enter();
      } catch (e) {
        if (e instanceof ApiError && e.status === 403 && inviteCode) {
          try {
            const p = await api(`/api/rooms/${roomId}/preview?c=${encodeURIComponent(inviteCode)}`);
            setPhase({ k: "join", ...p });
          } catch (e2) {
            setPhase({ k: "error", msg: errMsg(e2) });
          }
        } else {
          setPhase({ k: "error", msg: errMsg(e) });
        }
      }
    })();
  }, [roomId]);

  async function join() {
    setBusy(true);
    try {
      const { warning } = await api<{ warning?: string }>(`/api/rooms/${roomId}/join`, { body: { code: inviteCode } });
      if (warning) toast(warning, "error");
      haptic("success");
      await enter();
    } catch (e) {
      toast(errMsg(e), "error");
      setBusy(false);
    }
  }

  if (phase.k === "loading")
    return (
      <div class="center-fill">
        <div class="loader">
          <span>摊</span>
          <span>煎</span>
          <span>饼</span>
        </div>
      </div>
    );
  if (phase.k === "error")
    return (
      <div class="page">
        <div class="card join-card">
          <p style={{ fontFamily: "var(--kai)", fontSize: 20 }}>{phase.msg}</p>
          <button class="btn primary" onClick={() => navigate("/")}>
            返回首页
          </button>
        </div>
      </div>
    );
  if (phase.k === "join")
    return (
      <div class="page">
        <div class="brand">诗词摊煎饼</div>
        <div class="card join-card">
          <div class="hint">{phase.ownerName} 邀请你加入</div>
          <div class="room-name">「{phase.name}」</div>
          <div class="hint" style={{ marginBottom: 18 }}>
            已有 {phase.memberCount} 人
          </div>
          <div class="sheet-actions">
            <button class="btn" onClick={() => navigate("/")}>
              暂不加入
            </button>
            <button class="btn primary" disabled={busy} onClick={join}>
              {busy ? "加入中…" : "加入房间"}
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
        panel: boardsPanel,
        onPanel: setBoardsPanel,
      }}
    />
  );
}

export function GuestPage({ boardId }: { boardId: string }) {
  return <RoomView roomId={GUEST_BOARD_ID} boardId={boardId} />;
}

type Target =
  | { kind: "cell"; x: number; y: number }
  | { kind: "align"; x: number; y: number; ch: string; o: Orientation }
  | { kind: "edit"; lineId: string; original: string; grab: number };

const TIP_KEY = "jb:tip:select";

function RoomView(props: {
  roomId: string;
  boardId: string;
  online?: {
    boardState: RoomBoards;
    onBoards: (state: RoomBoards) => void;
    panel: BoardsPanel;
    onPanel: (panel: BoardsPanel) => void;
  };
}) {
  const roomRef = useRef<HTMLDivElement>(null);
  const composerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const topRef = useRef<HTMLDivElement>(null);
  const barRef = useRef<HTMLDivElement>(null);
  const selRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const storeRef = useRef<RoomStore | null>(null);
  if (!storeRef.current) storeRef.current = new RoomStore(props.roomId, props.boardId);
  const store = storeRef.current;
  if (props.online) store.onBoards = props.online.onBoards;
  const boardRef = useRef<Board | null>(null);
  const [, force] = useReducer((x: number) => x + 1, 0);

  const [composerOpen, setComposerOpen] = useState(false);
  const [target, setTarget] = useState<Target | null>(null);
  const [text, setText] = useState(() => store.getDraft());
  const [orient, setOrient] = useState<Orientation>("h");
  const [inputErr, setInputErr] = useState("");
  const [settings, setSettings] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const [exportSnapshot, setExportSnapshot] = useState<BoardExportSnapshot | null>(null);
  const [suggestOn, setSuggestOn] = useSuggestPref();
  const [hideSuggestFor, setHideSuggestFor] = useState("");
  const composerOpenRef = useRef(false);
  composerOpenRef.current = composerOpen;
  const targetRef = useRef<Target | null>(null);
  targetRef.current = target;

  useEffect(() => {
    document.body.classList.add("room-mode");
    const stopTrackingViewport = trackViewportOcclusion(roomRef.current!, composerRef.current!);
    store.onToast = (m, k) => toast(m, k);
    const board = new Board(canvasRef.current!, store, {
      onTap: (info) => handleTap(info),
      onLongPress: (info) => handleLongPress(info),
      onFrame: () => positionBars(),
      onMessage: (m) => toast(m, "error"),
    });
    boardRef.current = board;
    const measure = () => {
      board.insets.top = topRef.current?.getBoundingClientRect().bottom ?? 56;
    };
    measure();
    store.onFirstSync = () => {
      measure();
      if (!board.hasSavedCam) board.fitAll();
      if (store.pending) board.ensurePendingVisible();
    };
    const unsub = store.subscribe(() => force(0));
    const unsubLine = store.onLine((e) => {
      // 第一次落子后提示“轻点诗句可编辑”
      if (!e.settle || e.prev) return;
      try {
        if (localStorage.getItem(TIP_KEY)) return;
        localStorage.setItem(TIP_KEY, "1");
        setTimeout(() => toast("轻点盘面上的诗句，可以移动、改字或删除"), 700);
      } catch {
        // 无法保存提示状态时跳过。
      }
    });
    store.connect();
    const wake = () => document.visibilityState === "visible" && store.wake();
    const pause = () => store.pause();
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("online", wake);
    window.addEventListener("offline", pause);
    window.addEventListener("focus", wake);
    return () => {
      stopTrackingViewport?.();
      unsub();
      unsubLine();
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("online", wake);
      window.removeEventListener("offline", pause);
      window.removeEventListener("focus", wake);
      board.destroy();
      store.dispose();
      document.body.classList.remove("room-mode");
    };
  }, []);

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
      const gap = 12;
      let x = (r.left + r.right) / 2 - bw / 2;
      x = Math.max(8, Math.min(board.w - bw - 8, x));
      const below = r.bottom + gap;
      const above = r.top - gap - bh;
      const fitsBelow = below + bh <= board.h - board.insets.bottom;
      const fitsAbove = above >= board.insets.top + 6;
      let y = prefer === "below" ? (fitsBelow || !fitsAbove ? below : above) : fitsAbove || !fitsBelow ? above : below;
      y = Math.max(board.insets.top + 6, Math.min(board.h - bh - 8, y));
      el.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      el.style.visibility = "visible";
    };
    const p = store.pending;
    place(barRef.current, p && !store.dragging ? board.rectOf(p) : null, "below");
    const sel = store.selected ? store.lines.get(store.selected.lineId) : null;
    place(selRef.current, sel && !p ? board.rectOf(sel) : null, "above");
  }

  useEffect(() => positionBars());

  function openComposer(t: Target | null) {
    if (!store.canPlace) {
      toast("房间已被房主锁定", "error");
      return;
    }
    // iOS 需要在触发输入的同一次用户手势中聚焦，才能唤起键盘。
    flushSync(() => {
      setHideSuggestFor(t?.kind === "edit" ? t.original : "");
      if (t?.kind === "edit") {
        setText(t.original);
      } else if (targetRef.current?.kind === "edit") {
        setText(store.getDraft());
      }
      setTarget(t);
      setInputErr("");
      setComposerOpen(true);
      store.clearSelection();
    });
    inputRef.current?.focus({ preventScroll: true });
    if (t?.kind === "edit") inputRef.current?.select();
    if (t && t.kind !== "edit") boardRef.current?.focusCell(t.x, t.y);
  }

  function closeComposer() {
    if (targetRef.current?.kind === "edit") setText(store.getDraft());
    setComposerOpen(false);
    setTarget(null);
    setInputErr("");
    inputRef.current?.blur();
  }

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

  function handleLongPress(info: CellInfo) {
    if (info.lines.length === 0) {
      if (store.pending) return toast("请先放置或取消当前的诗句", "error");
      openComposer({ kind: "cell", x: info.x, y: info.y });
      return;
    }
    selectAt(info);
  }

  function generate() {
    const norm = normalizeText(text);
    if (!norm.ok) {
      setInputErr(norm.error);
      haptic("error");
      return;
    }
    const board = boardRef.current!;
    if (target?.kind === "edit") {
      const line = store.lines.get(target.lineId);
      if (!line) {
        setInputErr("这句诗已不存在");
        return;
      }
      if (norm.text === line.text) {
        setInputErr("文字没有变化");
        return;
      }
      if (store.pending) {
        setInputErr("请先放置或取消当前的诗句");
        return;
      }
      store.pickUp(line, target.grab, { text: norm.text });
      setText(store.getDraft());
      closeComposerAfterGenerate();
      return;
    }
    if (store.pending) {
      setInputErr("请先放置或取消当前的诗句");
      return;
    }
    const n = norm.chars.length;
    if (target?.kind === "align") {
      const indices = norm.chars.flatMap((c, i) => (c === target.ch ? [i] : []));
      if (indices.length === 0) {
        setInputErr(`句中没有「${target.ch}」字`);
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
    } else if (target?.kind === "cell") {
      store.createPending({ text: norm.text, o: orient, x: target.x, y: target.y, grab: 0 });
    } else {
      const c = board.centerCell();
      const grab = Math.floor((n - 1) / 2);
      const [dx, dy] = step(orient);
      store.createPending({ text: norm.text, o: orient, x: c.x - dx * grab, y: c.y - dy * grab, grab });
    }
    setText("");
    store.setDraft("");
    closeComposerAfterGenerate();
  }

  function closeComposerAfterGenerate() {
    setComposerOpen(false);
    setTarget(null);
    setInputErr("");
    inputRef.current?.blur();
    // 等键盘收起后再确保待定块可见
    setTimeout(() => boardRef.current?.ensurePendingVisible(), 260);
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
    toast(`已删除「${line.text}」`, "info", {
      label: "撤销",
      run: () => {
        const top = store.undoStack[store.undoStack.length - 1];
        if (top?.lineId === line.id && top.kind === "delete") store.undo();
        else toast("正在删除，请稍候再撤销");
      },
    });
  }

  const p = store.pending;
  const check = store.pendingCheck;
  const room = store.room;
  const boardName = props.online?.boardState.boards.find((board) => board.id === store.boardId)?.name;
  const exportTitle = store.guest ? store.guestBoardName : boardName;
  const canExport = store.synced && !!exportTitle && store.lines.size > 0;
  const onlineCount = store.online.size;
  const status = store.status;
  const visibleExport = status === "ended" ? null : exportSnapshot;
  const connecting = status === "connecting" || status === "reconnecting";
  const storageFailed = status === "storage-error";
  const selLine = store.selected ? store.lines.get(store.selected.lineId) : undefined;
  const selCh = store.selected ? store.grid.get(`${store.selected.x},${store.selected.y}`)?.ch : undefined;

  const roomView = (
    <div class="room" ref={roomRef} inert={connecting || storageFailed || (status === "open" && moreOpen) || !!visibleExport}>
      <canvas ref={canvasRef} class="board-canvas" />

      <div class="topbar" ref={topRef}>
        <button class="icon-btn" aria-label="返回" onClick={() => navigate(store.guest ? "/guest" : "/")}>
          <Icon name="back" />
        </button>
        {store.guest ? (
          <div class="room-title">
            <div class="t">{store.guestBoardName}</div>
            <div class="s">仅此浏览器保存 · {store.lines.size} 句</div>
          </div>
        ) : (
          <button class="room-title" onClick={() => props.online?.onPanel("list")} aria-haspopup="dialog">
            <div class="t">{room?.name ?? "　"}</div>
            <div class="s">
              <span class="board-name">{boardName}</span>
              <Icon name="chevronDown" size="xs" class="board-name-caret" />
              {status === "open" ? (
                <>
                  <span key={`on-${onlineCount}`} class="bump">
                    {onlineCount}
                  </span>
                  人 ·
                  <span key={`n-${store.lines.size}`} class="bump">
                    {store.lines.size}
                  </span>
                  句
                </>
              ) : (
                "连接中"
              )}
              {room?.locked ? " · 已锁定" : ""}
            </div>
          </button>
        )}
        <button
          class="icon-btn spin-ccw"
          aria-label="撤销"
          disabled={!store.undoStack.length || !store.connected || store.busy}
          onClick={() => store.undo()}
        >
          <Icon name="undo" />
        </button>
        <button
          class="icon-btn spin-cw"
          aria-label="重做"
          disabled={!store.redoStack.length || !store.connected || store.busy}
          onClick={() => store.redo()}
        >
          <Icon name="redo" />
        </button>
        <button class="icon-btn" aria-label="全览" onClick={() => boardRef.current?.fitAll()}>
          <Icon name="fit" />
        </button>
        <button class="icon-btn" aria-label="更多" aria-haspopup="dialog" onClick={() => {
          if (composerOpen) closeComposer();
          setMoreOpen(true);
        }}>
          <Icon name="more" />
        </button>
      </div>

      {store.synced && store.lines.size === 0 && !p && (
        <div class="empty-hint">
          <div class="big">盘面还是空的</div>
          点下方「写一句诗」开始摊煎饼
          <br />
          <span>也可以长按空白处，从那一格写起</span>
        </div>
      )}

      <div class="zoom-ctrl">
        <button aria-label="放大" onClick={() => boardRef.current?.zoomBy(1.35, undefined, undefined, true)}>
          <Icon name="plus" />
        </button>
        <button aria-label="缩小" onClick={() => boardRef.current?.zoomBy(1 / 1.35, undefined, undefined, true)}>
          <Icon name="minus" />
        </button>
      </div>

      {p && (
        <div class="float-bar" ref={barRef} style={{ visibility: "hidden" }}>
          <div class="bar-inner pending-bar" key={`${p.text}|${p.sourceId ?? ""}`}>
            {p.status === "submit" ? (
              <button disabled>
                <span class="spinner light" /> 落子中
              </button>
            ) : (
              <>
                <button class="bar-icon" aria-label="取消" onClick={cancelPending}>
                  <Icon name="close" />
                </button>
                <OrientSeg o={p.o} dark onPick={(a) => store.orientPending(a)} />
                {p.align && p.align.indices.length > 1 && (
                  <button onClick={() => store.cycleAlign()}>换一个「{p.align.ch}」</button>
                )}
                <button
                  key={check?.ok ? "ok" : "bad"}
                  class={`go ${check && !check.ok ? "bad" : "ready"}`}
                  onClick={() => store.commitPending()}
                >
                  {check && !check.ok ? reasonText(check.reason!) : (
                    <>
                      <Icon name="check" size="sm" />
                      {p.sourceId ? "放这里" : "落子"}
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
                {store.memberName(selLine.authorId)} · {ORIENT_LABEL[selLine.o]}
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
                    <Icon name="move" />移动
                  </button>
                  <button
                    onClick={() =>
                      store.pickUp(selLine, store.indexInLine(selLine, store.selected!.x, store.selected!.y), {
                        rotate: true,
                      })
                    }
                  >
                    <Icon name="rotate" />{axisOf(selLine.o) === "h" ? "改竖排" : "改横排"}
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
                    <Icon name="edit" />改字
                  </button>
                  <button class="danger" onClick={() => deleteLine(selLine)}>
                    <Icon name="trash" />删除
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
                  <i class="sel-char">{selCh}</i>接字
                </button>
              )}
            </div>
            {!store.canEditLine(selLine) && (
              <div class="sel-note">
                {room?.locked && store.me?.role !== "owner" ? "房间已锁定" : "只有作者和房主可以修改这句"}
              </div>
            )}
          </div>
        </div>
      )}

      <div class="composer" ref={composerRef}>
        {composerOpen ? (
          <div class="composer-panel" key="panel">
            {target && (
              <div class="composer-target">
                {target.kind === "cell"
                  ? "从长按的格子开始写"
                  : target.kind === "align"
                    ? `接「${target.ch}」字：句中须含有此字`
                    : `改字：「${target.original}」，位置不变`}
                {target.kind !== "edit" && (
                  <button
                    class="composer-target-clear"
                    onPointerDown={(e) => e.preventDefault()}
                    onClick={() => setTarget(null)}
                    aria-label="清除位置"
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
                  placeholder={target?.kind === "align" ? `含「${target.ch}」的一句诗` : "写一句诗"}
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
                {!target || target.kind === "cell" ? (
                  <OrientSeg
                    o={orient}
                    onPick={(a) => {
                      haptic("light");
                      setOrient(axisOf(orient) === a ? flipped(orient) : rotated(orient));
                    }}
                  />
                ) : null}
              </div>
              <div class="composer-foot">
                <button class="btn small ghost" onPointerDown={(e) => e.preventDefault()} onClick={closeComposer}>
                  收起
                </button>
                <button class="btn small primary" onPointerDown={(e) => e.preventDefault()} onClick={generate} disabled={!text.trim()}>
                  {target?.kind === "edit" ? "预览修改" : "生成活字"}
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
                  写一句诗
                </>
              ) : (
                <>
                  <Icon name="lock" />
                  房间已锁定
                </>
              )}
            </button>
          )
        )}
      </div>

      {status === "ended" && (
        <div class="ended">
          <div>
            {store.endReason === "deleted"
              ? "房间已被房主删除"
              : store.endReason === "kicked"
                ? "你已被移出房间"
                : "你不是该房间的成员"}
          </div>
          <button class="btn primary" onClick={() => navigate("/")}>
            返回首页
          </button>
        </div>
      )}

      {settings && room && <RoomSettingsSheet store={store} onClose={() => setSettings(false)} />}
      {props.online && props.online.panel !== "closed" && status === "open" && (
        <RoomBoardsSheet
          roomId={store.roomId}
          state={props.online.boardState}
          owner={store.me?.role === "owner"}
          managing={props.online.panel === "manage"}
          onManage={(manage) => props.online?.onPanel(manage ? "manage" : "list")}
          activeLineCount={store.lines.size}
          activeEditedAt={store.lastBoardEditAt}
          onClose={() => props.online?.onPanel("closed")}
        />
      )}
    </div>
  );

  return (
    <>
      {roomView}
      {moreOpen && status === "open" && (
        <Sheet title="更多" onClose={() => setMoreOpen(false)}>
          <button class="btn block" disabled={!canExport} onClick={() => {
            if (!canExport || !exportTitle) return;
            setExportSnapshot({ title: exportTitle, lines: [...store.lines.values()], date: Date.now() });
            setMoreOpen(false);
          }}>
            <Icon name="image" size="sm" />
            导出盘面
          </button>
          {!canExport && <p class="hint">落子后即可导出盘面。</p>}
          {!store.guest && room && (
            <button class="btn block room-more-settings" onClick={() => {
              setMoreOpen(false);
              setSettings(true);
            }}>
              <Icon name="settings" size="sm" />
              房间设置
            </button>
          )}
        </Sheet>
      )}
      {visibleExport && (
        <BoardExportSheet snapshot={visibleExport} onClose={() => setExportSnapshot(null)} />
      )}
      {!visibleExport && (connecting || storageFailed) && (
        <div class="connection-screen">
          <div>
            {storageFailed ? (
              <p role="alert">{store.storageError}</p>
            ) : store.connectionError ? (
              <p role="alert">{store.connectionError}</p>
            ) : (
              <p role="status">
                <span class="spinner" /> {store.guest ? "正在读取本地棋盘…" : store.synced ? "房间连接已断开，正在重连…" : "正在连接房间…"}
              </p>
            )}
            {storageFailed && (
              <button class="btn primary" onClick={() => store.connect()}>
                重新读取
              </button>
            )}{" "}
            {store.connectionError && (
              <button class="btn primary" onClick={() => store.connect()}>
                重试联机
              </button>
            )}{" "}
            <button class="btn" onClick={() => navigate(store.guest ? "/guest" : "/")}>
              {store.guest ? "返回本地棋盘" : "返回首页"}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
