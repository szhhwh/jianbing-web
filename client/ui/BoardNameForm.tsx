import { useState } from "preact/hooks";
import { LIMITS } from "../../shared/protocol";
import type { BoardSize } from "../../shared/rules";
import { t } from "../../shared/i18n";
import { errMsg } from "../api";
import { BoardSizeField, readBoardSize } from "./BoardSizeField";

export function BoardNameForm(props: {
  initialName?: string;
  onSave: (name: string, size?: BoardSize) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(props.initialName ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const label = props.initialName === undefined ? t("common.create") : t("common.save");
  const busyLabel = props.initialName === undefined ? t("common.creating") : t("common.saving");
  const trimmed = name.normalize("NFC").trim();

  async function submit(event: Event) {
    event.preventDefault();
    if (Array.from(trimmed).length > LIMITS.boardNameMax) {
      setError(t("boards.nameMaxLength", { max: LIMITS.boardNameMax }));
      return;
    }
    if (!trimmed || busy || trimmed === props.initialName) return;
    setError("");
    setBusy(true);
    try {
      await props.onSave(trimmed, readBoardSize(event.currentTarget as HTMLFormElement));
      props.onClose();
    } catch (error) {
      setError(errMsg(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <div class="field">
        <label for="board-name">{t("boards.nameLabel")}</label>
        <input
          class="input"
          id="board-name"
          value={name}
          maxLength={LIMITS.boardNameMax * 2}
          onInput={(event) => setName(event.currentTarget.value)}
          autoFocus
          required
        />
      </div>
      {props.initialName === undefined && <BoardSizeField />}
      {error && <div class="error" role="alert">{error}</div>}
      <div class="sheet-actions">
        <button type="button" class="btn" onClick={props.onClose} disabled={busy}>{t("common.cancel")}</button>
        <button class="btn primary" disabled={busy || !trimmed || trimmed === props.initialName}>
          {busy ? busyLabel : label}
        </button>
      </div>
    </form>
  );
}
