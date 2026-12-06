import { useState } from "preact/hooks";
import { LIMITS, sortBoards, type RoomBoards } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import { api, errMsg } from "../api";
import { BoardDetails } from "../ui/BoardDetails";
import { BoardManagementActions, BoardManagementSheet, type BoardManagementSelection } from "../ui/BoardManagementSheet";
import { BoardNameForm } from "../ui/BoardNameForm";
import { Icon } from "../ui/Icon";
import { Sheet } from "../ui/Sheet";

export function RoomBoardsSheet(props: {
  roomId: string;
  state: RoomBoards;
  owner: boolean;
  managing: boolean;
  onManage: (manage: boolean) => void;
  activeLineCount: number;
  activeEditedAt: number | null;
  onClose: () => void;
}) {
  const [creating, setCreating] = useState(false);
  const [switching, setSwitching] = useState(false);
  const [error, setError] = useState("");
  const [selection, setSelection] = useState<BoardManagementSelection | null>(null);
  const path = `/api/rooms/${props.roomId}/boards`;
  const boards = sortBoards(props.state.boards.map((board) => board.id === props.state.activeBoardId ? {
    ...board,
    lineCount: props.activeLineCount,
    savedAt: Math.max(board.savedAt ?? 0, props.activeEditedAt ?? 0) || null,
  } : board));
  const managing = props.owner && props.managing;
  const managed = managing ? boards.find((board) => board.id === selection?.id) : undefined;

  async function activate(boardId: string) {
    if (switching) return;
    setSwitching(true);
    setError("");
    try {
      await api(`${path}/${boardId}/activate`, { method: "POST" });
      props.onClose();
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
        onRename={async (name) => { await api(boardPath, { method: "PATCH", body: { name } }); }}
        onDelete={async () => { await api(boardPath, { method: "DELETE" }); }}
        afterDelete={afterDelete}
        onClose={() => setSelection(null)}
      />
    );
  }

  return (
    <Sheet
      title={creating ? t("boards.newRoomBoardTitle") : t("boards.roomBoardsTitle")}
      titleAction={props.owner && !creating && (
        <button class="btn small" disabled={switching} onClick={() => props.onManage(!managing)}>
          {managing ? t("common.done") : t("boards.manageBoards")}
        </button>
      )}
      onClose={props.onClose}
    >
      {creating ? (
        <BoardNameForm
          onSave={async (name) => { await api(path, { body: { name } }); }}
          onClose={() => setCreating(false)}
        />
      ) : (
        <>
          {!managing && <p class="hint">{props.owner ? t("boards.ownerSwitchHint") : t("boards.memberSwitchHint")}</p>}
          <div class="room-list">
            {boards.map((board) => {
              const active = board.id === props.state.activeBoardId;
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
                  {managing && <BoardManagementActions board={board} onSelect={setSelection} />}
                </div>
              );
            })}
          </div>
          {error && <p class="error" role="alert">{error}</p>}
          {props.owner && !managing && props.state.boards.length < LIMITS.maxBoardsPerRoom && (
            <button class="btn primary block room-add-board" disabled={switching} onClick={() => setCreating(true)}>
              <Icon name="plus" size="sm" />
              {t("boards.newBoardBtn")}
            </button>
          )}
        </>
      )}
    </Sheet>
  );
}
