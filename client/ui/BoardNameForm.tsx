import { useState } from "preact/hooks";
import { LIMITS } from "../../shared/protocol";
import { errMsg } from "../api";

export function BoardNameForm(props: {
  initialName?: string;
  onSave: (name: string) => Promise<void>;
  onClose: () => void;
}) {
  const [name, setName] = useState(props.initialName ?? "");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const label = props.initialName === undefined ? "创建" : "保存";
  const trimmed = name.normalize("NFC").trim();

  async function submit(event: Event) {
    event.preventDefault();
    if (Array.from(trimmed).length > LIMITS.boardNameMax) {
      setError(`棋盘名称最多 ${LIMITS.boardNameMax} 个字`);
      return;
    }
    if (!trimmed || busy || trimmed === props.initialName) return;
    setError("");
    setBusy(true);
    try {
      await props.onSave(trimmed);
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
        <label for="board-name">棋盘名称</label>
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
      {error && <div class="error" role="alert">{error}</div>}
      <div class="sheet-actions">
        <button type="button" class="btn" onClick={props.onClose} disabled={busy}>取消</button>
        <button class="btn primary" disabled={busy || !trimmed || trimmed === props.initialName}>
          {busy ? `${label}中…` : label}
        </button>
      </div>
    </form>
  );
}
