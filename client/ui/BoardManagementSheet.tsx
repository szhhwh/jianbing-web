import { useState } from "preact/hooks";
import type { BoardInfo } from "../../shared/protocol";
import { t } from "../../shared/i18n";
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
        aria-label={t("boards.renameBoardAria", { name })}
        onClick={() => props.onSelect({ id, action: "rename" })}
      >
        {t("common.rename")}
      </button>
      <button
        class="btn small danger"
        aria-label={t("boards.deleteBoardAria", { name })}
        onClick={() => props.onSelect({ id, action: "delete" })}
      >
        {t("common.delete")}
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
    <Sheet title={t("boards.renameSheetTitle")} onClose={props.onClose}>
      <BoardNameForm initialName={props.board.name} onSave={props.onRename} onClose={props.onClose} />
    </Sheet>
  );

  return (
    <Sheet title={t("boards.deleteSheetTitle")} closeDisabled={busy} onClose={props.onClose}>
      <p>
        {t("boards.deleteConfirmPrefix", { name: props.board.name })}
        {props.board.lineCount > 0 && t("boards.deleteConfirmLines", { count: props.board.lineCount })}
        {t("boards.deleteConfirmSuffix")}
      </p>
      {props.afterDelete && <p class="hint">{props.afterDelete}</p>}
      {error && <p class="error" role="alert">{error}</p>}
      <div class="sheet-actions">
        <button class="btn" onClick={props.onClose} disabled={busy}>{t("common.cancel")}</button>
        <button class="btn danger solid" onClick={() => void remove()} disabled={busy}>
          {busy ? t("common.deleting") : t("common.confirmDelete")}
        </button>
      </div>
    </Sheet>
  );
}
