import { useState } from "preact/hooks";
import { LIMITS, sortBoards, type RoomBoards } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import { api, errMsg } from "../api";
import { openPanel, useRoute } from "../router";
import { BoardDetails } from "../ui/BoardDetails";
import { BoardManagementActions, BoardManagementSheet } from "../ui/BoardManagementSheet";
import { BoardSettingsForm } from "../ui/BoardSettingsForm";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";

export function RoomBoardsSheet(props: {
  roomId: string;
  state: RoomBoards;
  owner: boolean;
  activeLineCount: number;
  activeEditedAt: number | null;
  previewId?: string;
  loadingPreview: boolean;
}) {
  const { panel, panels, closePanel, closePanels, returningToPanel } = useRoute();
  const creating = props.owner && panel?.kind === "new-room-board";
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const selection = panel?.kind === "board-action" ? panel : null;
  const path = `/api/rooms/${props.roomId}/boards`;
  const boards = sortBoards(props.state.boards.map((board) => board.id === props.state.activeBoardId ? {
    ...board,
    lineCount: props.activeLineCount,
    savedAt: Math.max(board.savedAt ?? 0, props.activeEditedAt ?? 0) || null,
  } : board));
  const managing = props.owner && panels.some((item) => item.kind === "room-manage");
  const managed = managing ? boards.find((board) => board.id === selection?.id) : undefined;

  function viewBoard(id: string) {
    if (id === props.state.activeBoardId) return closePanels();
    if (id === props.previewId) return closePanel();
    openPanel({ kind: "board-preview", id, activeBoardId: props.state.activeBoardId }, { replaceExisting: true });
  }

  async function activate(boardId: string) {
    if (switching) return;
    setSwitching(true);
    setError("");
    try {
      await api(`${path}/${boardId}/activate`, { method: "POST" });
      closePanel();
    } catch (error) {
      setError(errMsg(error));
    } finally {
      setSwitching(false);
    }
  }

  if (selection && managed) {
    const boardPath = `${path}/${managed.id}`;
    const active = managed.id === props.state.activeBoardId;
    const afterDelete = active
      ? boards.length === 1 ? t("boards.afterDeleteOnlyBoard") : t("boards.afterDeleteSwitchBoard")
      : undefined;
    return (
      <BoardManagementSheet
        key={managed.id}
        board={managed}
        action={selection.action}
        onUpdate={async (changes) => { await api(boardPath, { method: "PATCH", body: changes }); }}
        onDelete={async () => { await api(boardPath, { method: "DELETE" }); }}
        afterDelete={afterDelete}
        onClose={closePanel}
      />
    );
  }

  return (
    <Sheet
      title={creating ? t("boards.newRoomBoardTitle") : t("boards.roomBoardsTitle")}
      animateEntry={!returningToPanel}
      titleAction={props.owner && !creating && (
        <button class="btn small" disabled={switching} onClick={() => {
          if (managing) closePanel();
          else openPanel({ kind: "room-manage" });
        }}>
          {managing ? t("common.done") : t("boards.manageBoards")}
        </button>
      )}
      onClose={closePanel}
      closeDisabled={switching}
    >
      {props.loadingPreview ? (
        <p role="status"><span class="spinner" /> {t("boards.loadingPreview")}</p>
      ) : creating ? (
        <BoardSettingsForm
          onSave={async (settings, size) => { await api(path, { body: { ...settings, size } }); }}
          onClose={closePanel}
        />
      ) : (
        <>
          {!managing && <p class="hint">{props.owner ? t("boards.ownerSwitchHint") : t("boards.memberSwitchHint")}</p>}
          <div class="room-list">
            {boards.map((board) => {
              const active = board.id === props.state.activeBoardId;
              const viewing = board.id === props.previewId;
              if (!props.owner && (!active || props.previewId)) return (
                <button
                  class="room-card"
                  key={board.id}
                  aria-label={active ? t("boards.returnToActive") : t("boards.viewBoardAria", { name: board.name })}
                  aria-current={viewing}
                  onClick={() => viewBoard(board.id)}
                >
                  <BoardDetails board={board} />
                  <span class="board-card-action">
                    {active ? t("boards.activeBoard") : viewing ? t("boards.viewingBoard") : t("boards.viewBoard")}
                  </span>
                  <Icon name="chevronRight" size="sm" class="room-card-chevron" />
                </button>
              );
              return (
                <div class="room-card board-list-card" key={board.id}>
                  <div class="board-card-heading">
                    <BoardDetails board={board} />
                    {active ? <span class="hint board-card-action">{t("boards.activeBoard")}</span> : props.owner && !managing && (
                      <button class="btn small board-card-action" disabled={switching} onClick={() => void activate(board.id)} aria-label={t("boards.setActiveBoardAria", { name: board.name })}>
                        {t("boards.setActiveBoard")}
                      </button>
                    )}
                  </div>
                  {managing && <BoardManagementActions board={board} onSelect={(action) => openPanel({ kind: "board-action", ...action })} />}
                </div>
              );
            })}
          </div>
          {error && <p class="error" role="alert">{error}</p>}
          {props.owner && !managing && props.state.boards.length < LIMITS.maxBoardsPerRoom && (
            <button class="btn primary block room-add-board" disabled={switching} onClick={() => openPanel({ kind: "new-room-board" })}>
              <Icon name="plus" size="sm" />
              {t("boards.newBoardBtn")}
            </button>
          )}
        </>
      )}
    </Sheet>
  );
}
