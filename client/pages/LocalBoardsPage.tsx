import { useEffect, useState } from "preact/hooks";
import { sortBoards, type BoardInfo, type BoardSettings } from "../../shared/protocol";
import type { BoardSize } from "../../shared/rules";
import { t } from "../../shared/i18n";
import {
  createGuestBoard, deleteGuestBoard, GUEST_BOARD_ID, GuestBoardMissing, listGuestBoards, updateGuestBoard,
} from "../room/guest-board";
import { clearBoardCache } from "../room/store";
import { openPage, openPanel, routes, useRoute } from "../router";
import { BoardDetails } from "../ui/BoardDetails";
import { BoardManagementActions, BoardManagementSheet } from "../ui/BoardManagementSheet";
import { BoardSettingsForm } from "../ui/BoardSettingsForm";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";

export function LocalBoardsPanel() {
  const [boards, setBoards] = useState<BoardInfo[] | null>(null);
  const [failed, setFailed] = useState(false);
  const { panel, panels, closePanel, replacePanelWithPage } = useRoute();
  const creating = panel?.kind === "new-local-board";
  const managing = panels.some((item) => item.kind === "local-manage");
  const selection = panel?.kind === "board-action" ? panel : null;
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

  async function create(settings: BoardSettings, size?: BoardSize) {
    try {
      const board = await createGuestBoard(settings, size);
      setBoards((current) => current && sortBoards([...current, board]));
      replacePanelWithPage(routes.guestBoard(board.id));
    } catch {
      throw new Error(t("boards.localSaveError"));
    }
  }

  async function update(id: string, changes: Partial<BoardSettings>) {
    try {
      const updated = await updateGuestBoard(id, changes);
      setBoards((current) => current && sortBoards(current.map((board) => board.id === id ? updated : board)));
    } catch (error) {
      if (error instanceof GuestBoardMissing) throw error;
      throw new Error(t("boards.localSettingsError"));
    }
  }

  async function remove(id: string) {
    try {
      await deleteGuestBoard(id);
    } catch {
      throw new Error(t("boards.localDeleteError"));
    }
    clearBoardCache(GUEST_BOARD_ID, id);
    setBoards((current) => current && current.filter((board) => board.id !== id));
  }

  return (
    <>
      <div class="local-board-tools">
        {managing ? (
          <h2>{t("boards.localTitle")}</h2>
        ) : (
          <button class="btn primary" disabled={failed} onClick={() => openPanel({ kind: "new-local-board" })}>
            <Icon name="plus" size="sm" />
            {t("boards.newBoardBtn")}
          </button>
        )}
        <button class="btn" disabled={!managing && (failed || !boards?.length)} onClick={() => {
          if (managing) closePanel();
          else openPanel({ kind: "local-manage" });
        }}>
          {managing ? t("common.done") : t("boards.manageBoards")}
        </button>
      </div>
      <p class="hint">{t("boards.localHint")}</p>
      {failed && <p class="error" role="alert">{t("boards.localReadError")}</p>}
      {!boards && !failed && <p class="hint" role="status">{t("boards.localLoading")}</p>}
      {boards?.length === 0 && <div class="empty">{t("boards.localEmpty")}</div>}
      <div class="room-list">
        {boards?.map((board) => managing ? (
          <div class="room-card board-list-card" key={board.id}>
            <BoardDetails board={board} />
            <BoardManagementActions board={board} onSelect={(action) => openPanel({ kind: "board-action", ...action })} />
          </div>
        ) : (
          <button class="room-card" key={board.id} onClick={() => openPage(routes.guestBoard(board.id))}>
            <BoardDetails board={board} />
            <Icon name="chevronRight" size="sm" class="room-card-chevron" />
          </button>
        ))}
      </div>
      {creating && (
        <Sheet title={t("boards.newLocalBoardTitle")} onClose={closePanel}>
          <BoardSettingsForm onSave={create} onClose={closePanel} />
        </Sheet>
      )}
      {selection && managed && (
        <BoardManagementSheet
          key={managed.id}
          board={managed}
          action={selection.action}
          onUpdate={(changes) => update(managed.id, changes)}
          onDelete={() => remove(managed.id)}
          onClose={closePanel}
        />
      )}
    </>
  );
}
