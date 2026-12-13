import { useState } from "preact/hooks";
import { LIMITS, type BoardSettings } from "../../shared/protocol";
import type { BoardSize } from "../../shared/rules";
import { t } from "../../shared/i18n";
import { errMsg } from "../api";
import { BoardSizeField, readBoardSize } from "./BoardSizeField";

export function DeduplicateField(props: { value: boolean; onChange: (value: boolean) => void }) {
  return (
    <div class="switch-row">
      <div>
        {t("boards.deduplicate")}
        <div class="d" id="deduplicate-hint">{t("boards.deduplicateHint")}</div>
      </div>
      <button type="button" role="switch" aria-checked={props.value} aria-label={t("boards.deduplicate")}
        aria-describedby="deduplicate-hint" class={`switch ${props.value ? "on" : ""}`}
        onClick={() => props.onChange(!props.value)} />
    </div>
  );
}

export function BoardSettingsForm(props: {
  initial?: BoardSettings;
  onSave: (settings: BoardSettings, size?: BoardSize) => Promise<void>;
  onClose: () => void;
}) {
  const [draftName, setName] = useState<string>();
  const [draftDeduplicate, setDeduplicate] = useState<boolean>();
  const name = draftName ?? props.initial?.name ?? "";
  const deduplicateLines = draftDeduplicate ?? props.initial?.deduplicateLines ?? false;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const label = props.initial ? t("common.save") : t("common.create");
  const busyLabel = props.initial ? t("common.saving") : t("common.creating");
  const trimmed = name.normalize("NFC").trim();
  const unchanged = trimmed === props.initial?.name && deduplicateLines === props.initial.deduplicateLines;

  async function submit(event: Event) {
    event.preventDefault();
    if (Array.from(trimmed).length > LIMITS.boardNameMax) {
      setError(t("boards.nameMaxLength", { max: LIMITS.boardNameMax }));
      return;
    }
    if (!trimmed || busy || unchanged) return;
    setError("");
    setBusy(true);
    try {
      await props.onSave({ name: trimmed, deduplicateLines }, readBoardSize(event.currentTarget as HTMLFormElement));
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
          onInput={(event) => setName(event.currentTarget.value === props.initial?.name ? undefined : event.currentTarget.value)}
          autoFocus={!props.initial}
          required
        />
      </div>
      {!props.initial && <BoardSizeField />}
      <DeduplicateField value={deduplicateLines} onChange={(value) => setDeduplicate(value === props.initial?.deduplicateLines ? undefined : value)} />
      {error && <div class="error" role="alert">{error}</div>}
      <div class="sheet-actions">
        <button type="button" class="btn" onClick={props.onClose} disabled={busy}>{t("common.cancel")}</button>
        <button class="btn primary" disabled={busy || !trimmed || unchanged}>
          {busy ? busyLabel : label}
        </button>
      </div>
    </form>
  );
}
