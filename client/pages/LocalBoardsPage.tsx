import { useEffect, useState } from "preact/hooks";
import { sortBoards, type BoardInfo } from "../../shared/protocol";
import {
  createGuestBoard, deleteGuestBoard, GUEST_BOARD_ID, GuestBoardMissing, listGuestBoards, renameGuestBoard,
} from "../room/guest-board";
import { clearBoardCache } from "../room/store";
import { navigate } from "../router";
import { BoardDetails } from "../ui/BoardDetails";
import { BoardManagementActions, BoardManagementSheet, type BoardManagementSelection } from "../ui/BoardManagementSheet";
import { BoardNameForm } from "../ui/BoardNameForm";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";

export function LocalBoardsPanel() {
  const [boards, setBoards] = useState<BoardInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [creating, setCreating] = useState(false);
  const [managing, setManaging] = useState(false);
  const [selection, setSelection] = useState<BoardManagementSelection | null>(null);
  const managed = boards?.find((board) => board.id === selection?.id);

  useEffect(() => {
    let active = true;
    const load = () => listGuestBoards().then(
      (boards) => {
        if (!active) return;
        setBoards(sortBoards(boards));
        setFailed(false);
      },
      () => active && setFailed(true),
    );
    void load();
    window.addEventListener("focus", load);
    return () => {
      active = false;
      window.removeEventListener("focus", load);
    };
  }, []);

  function open(id: string) {
    navigate(`/guest/${id}`);
  }

  async function create(name: string) {
    try {
      const board = await createGuestBoard(name);
      open(board.id);
    } catch {
      throw new Error("无法保存棋盘，请检查浏览器是否允许保存网站数据。");
    }
  }

  async function rename(id: string, name: string) {
    try {
      const renamed = await renameGuestBoard(id, name);
      setBoards((current) => current && sortBoards(current.map((board) => board.id === id ? renamed : board)));
    } catch (error) {
      if (error instanceof GuestBoardMissing) throw error;
      throw new Error("无法保存棋盘名称，请稍后重试。");
    }
  }

  async function remove(id: string) {
    try {
      await deleteGuestBoard(id);
    } catch {
      throw new Error("无法删除棋盘，请稍后重试。");
    }
    clearBoardCache(GUEST_BOARD_ID, id);
    setBoards((current) => current && current.filter((board) => board.id !== id));
  }

  return (
    <>
      <div class="local-board-tools">
        {managing ? (
          <h2>本地棋盘</h2>
        ) : (
          <button class="btn primary" disabled={failed} onClick={() => setCreating(true)}>
            <Icon name="plus" size="sm" />
            新建棋盘
          </button>
        )}
        <button class="btn" disabled={!managing && (failed || !boards?.length)} onClick={() => setManaging(!managing)}>
          {managing ? "完成" : "管理棋盘"}
        </button>
      </div>
      <p class="hint">棋盘和进度只保存在此浏览器。</p>
      {failed && <p class="error" role="alert">无法读取本地棋盘，请检查浏览器是否允许保存网站数据。</p>}
      {!boards && !failed && <p class="hint" role="status">正在读取本地棋盘…</p>}
      {boards?.length === 0 && <div class="empty">还没有本地棋盘。</div>}
      <div class="room-list">
        {boards?.map((board) => managing ? (
          <div class="room-card board-list-card" key={board.id}>
            <BoardDetails board={board} />
            <BoardManagementActions board={board} onSelect={setSelection} />
          </div>
        ) : (
          <button class="room-card" key={board.id} onClick={() => open(board.id)}>
            <BoardDetails board={board} />
            <Icon name="chevronRight" size="sm" class="room-card-chevron" />
          </button>
        ))}
      </div>
      {creating && (
        <Sheet title="新建本地棋盘" onClose={() => setCreating(false)}>
          <BoardNameForm onSave={create} onClose={() => setCreating(false)} />
        </Sheet>
      )}
      {selection && managed && (
        <BoardManagementSheet
          key={managed.id}
          board={managed}
          action={selection.action}
          onRename={(name) => rename(managed.id, name)}
          onDelete={() => remove(managed.id)}
          onClose={() => setSelection(null)}
        />
      )}
    </>
  );
}
