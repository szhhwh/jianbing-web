import { useState } from "preact/hooks";
import { t } from "../../shared/i18n";
import { isBoardSize, MAX_BOARD_SIDE, type BoardSize } from "../../shared/rules";

export function readBoardSize(form: HTMLFormElement): BoardSize | undefined {
  const fields = new FormData(form);
  if (!fields.has("board-width")) return;
  const size = { width: Number(fields.get("board-width")), height: Number(fields.get("board-height")) };
  if (!isBoardSize(size)) throw new Error(t("boards.invalidSize", { max: MAX_BOARD_SIDE }));
  return size;
}

export function BoardSizeField({ first = false }: { first?: boolean }) {
  const [fixed, setFixed] = useState(false);
  return (
    <fieldset class="board-size">
      <legend>{first ? t("boards.firstSizeLabel") : t("boards.sizeLabel")}</legend>
      <div class="tabs">
        <button type="button" class={!fixed ? "active" : ""} aria-pressed={!fixed} onClick={() => setFixed(false)}>
          {t("boards.unlimited")}
        </button>
        <button type="button" class={fixed ? "active" : ""} aria-pressed={fixed} onClick={() => setFixed(true)}>
          {t("boards.fixed")}
        </button>
      </div>
      {fixed && (
        <div class="board-dimensions">
          {(["width", "height"] as const).map((side) => (
            <div class="field" key={side}>
              <label for={`board-${side}`}>{t(`boards.${side}`)}</label>
              <input class="input" type="number" inputMode="numeric" id={`board-${side}`} name={`board-${side}`}
                min={1} max={MAX_BOARD_SIDE} step={1} required placeholder={`1–${MAX_BOARD_SIDE}`} />
            </div>
          ))}
        </div>
      )}
      <div class="hint">{t("boards.sizeImmutable")}</div>
    </fieldset>
  );
}
