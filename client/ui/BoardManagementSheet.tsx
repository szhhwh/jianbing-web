import { useState } from "preact/hooks";
import type { BoardInfo } from "../../shared/protocol";
import { errMsg } from "../api";
import { BoardNameForm } from "./BoardNameForm";
import { Sheet } from "./Sheet";

export type BoardManagementAction = "rename" | "delete";
export type BoardManagementSelection = { id: string; action: BoardManagementAction };

export function BoardManagementActions(props: {
  board: BoardInfo;
  onSelect: (selection: BoardManagementSelection) => void;
}) {
  const { id, name } = props.board;
  return (
    <div class="board-management-actions">
      <button
        class="btn small"
        aria-label={`重命名 ${name}`}
        onClick={() => props.onSelect({ id, action: "rename" })}
      >
        重命名
      </button>
      <button
        class="btn small danger"
        aria-label={`删除 ${name}`}
        onClick={() => props.onSelect({ id, action: "delete" })}
      >
        删除
      </button>
    </div>
  );
}

export function BoardManagementSheet(props: {
  board: BoardInfo;
  action: BoardManagementAction;
  onRename: (name: string) => Promise<void>;
  onDelete: () => Promise<void>;
  afterDelete?: string;
  onClose: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  async function remove() {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await props.onDelete();
      props.onClose();
    } catch (error) {
      setError(errMsg(error));
    } finally {
      setBusy(false);
    }
  }

  if (props.action === "rename") return (
    <Sheet title="重命名棋盘" onClose={props.onClose}>
      <BoardNameForm initialName={props.board.name} onSave={props.onRename} onClose={props.onClose} />
    </Sheet>
  );

  return (
    <Sheet title="删除棋盘" closeDisabled={busy} onClose={props.onClose}>
      <p>
        将永久删除「{props.board.name}」
        {props.board.lineCount > 0 && `及其中的 ${props.board.lineCount} 句诗`}。
      </p>
      {props.afterDelete && <p class="hint">{props.afterDelete}</p>}
      {error && <p class="error" role="alert">{error}</p>}
      <div class="sheet-actions">
        <button class="btn" onClick={props.onClose} disabled={busy}>取消</button>
        <button class="btn danger solid" onClick={() => void remove()} disabled={busy}>
          {busy ? "删除中…" : "确认删除"}
        </button>
      </div>
    </Sheet>
  );
}
