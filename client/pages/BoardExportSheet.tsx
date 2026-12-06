import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { LIMITS } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import {
  boardImageSize, boardImageSizeError, downloadBoardImage, drawBoardImage, EXPORT_FORMATS, prepareBoardImage, supportedExportFormats,
  type BoardExportSnapshot, type ExportFormat,
} from "../board/export";
import { Sheet } from "../ui/Sheet";

const exportDate = new Intl.DateTimeFormat("zh-CN", { dateStyle: "medium" });

export function BoardExportSheet({ snapshot, onClose }: { snapshot: BoardExportSnapshot; onClose: () => void }) {
  const board = useMemo(() => prepareBoardImage(snapshot.lines), [snapshot]);
  const preview = useRef<HTMLCanvasElement>(null);
  const [title, setTitle] = useState(snapshot.title);
  const [showLogo, setShowLogo] = useState(true);
  const [showCount, setShowCount] = useState(true);
  const [showDate, setShowDate] = useState(false);
  const [logo, setLogo] = useState<HTMLImageElement | null>();
  const [formats] = useState(supportedExportFormats);
  const [format, setFormat] = useState<ExportFormat>(EXPORT_FORMATS[0]);
  const [scale, setScale] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const imageTitle = title.trim() || snapshot.title;
  const imageLogo = showLogo ? logo ?? null : null;
  const dateLabel = showDate ? exportDate.format(snapshot.date) : "";
  const size = boardImageSize(board, scale);
  const sizeError = boardImageSizeError(size, format);

  useEffect(() => {
    const image = new Image();
    image.onload = () => setLogo(image);
    image.onerror = () => setLogo(null);
    image.src = "/icons/icon-192.png";
    return () => {
      image.onload = null;
      image.onerror = null;
    };
  }, []);

  useLayoutEffect(() => {
    const previewScale = Math.min(1, 900 / Math.max(board.width, board.height));
    drawBoardImage(preview.current!, board, { title: imageTitle, logo: imageLogo, showCount, dateLabel }, previewScale);
  }, [board, imageTitle, imageLogo, showCount, dateLabel]);

  async function download() {
    if (busy || sizeError) return;
    setBusy(true);
    setError("");
    const canvas = document.createElement("canvas");
    try {
      drawBoardImage(canvas, board, { title: imageTitle, logo: imageLogo, showCount, dateLabel }, scale);
      await downloadBoardImage(canvas, imageTitle, format);
    } catch {
      setError(t("export.downloadFailed"));
    } finally {
      canvas.width = canvas.height = 0;
      setBusy(false);
    }
  }

  return (
    <Sheet title={t("export.sheetTitle")} className="board-export-sheet" onClose={onClose} closeDisabled={busy}>
      <div class="board-export-layout">
        <section class="board-export-preview" aria-label={t("export.previewAria")}>
          <div class="board-export-preview-bar">
            <strong>{t("export.fullBoard")}</strong>
            <span>{size.width} × {size.height} px</span>
          </div>
          <div class="board-export-image">
            <canvas ref={preview} role="img" aria-label={t("export.previewCanvasAria", { title: imageTitle })} />
          </div>
        </section>
        <div class="board-export-settings">
          <div class="field">
            <label for="board-export-title">{t("export.imageTitleLabel")}</label>
            <input
              id="board-export-title"
              class="input"
              placeholder={snapshot.title}
              value={title}
              maxLength={LIMITS.boardNameMax * 2}
              onInput={(event) => setTitle(event.currentTarget.value)}
            />
          </div>
          <div class="board-export-checks" role="group" aria-label={t("export.extraInfoAria")}>
            <label><input type="checkbox" checked={showLogo && logo !== null} disabled={logo === null} onChange={() => setShowLogo(!showLogo)} />Logo</label>
            <label><input type="checkbox" checked={showCount} onChange={() => setShowCount(!showCount)} />{t("export.lineCount")}</label>
            <label><input type="checkbox" checked={showDate} onChange={() => setShowDate(!showDate)} />{t("export.date")}</label>
          </div>
          {logo === null && <p class="hint">{t("export.logoUnavailable")}</p>}
          <div class="board-export-file-options">
            <div class="field">
              <label for="board-export-format">{t("export.formatLabel")}</label>
              <select
                id="board-export-format"
                class="input"
                value={format.mime}
                onChange={(event) => setFormat(formats.find((item) => item.mime === event.currentTarget.value)!)}
              >
                {formats.map((item) => <option key={item.mime} value={item.mime}>{item.name}</option>)}
              </select>
            </div>
            <div class="field">
              <label for="board-export-resolution">{t("export.resolutionLabel")}</label>
              <select
                id="board-export-resolution"
                class="input"
                value={scale}
                onChange={(event) => setScale(Number(event.currentTarget.value))}
              >
                <option value={1}>{t("export.resolutionStandard")}</option>
                <option value={1.5}>{t("export.resolutionHigh")}</option>
                <option value={2}>{t("export.resolutionUltra")}</option>
              </select>
            </div>
          </div>
          <p class="hint">{format.hint}</p>
          {(sizeError || error) && <p class="error" role="alert">{sizeError || error}</p>}
          <button class="btn primary block" disabled={busy || !!sizeError || (showLogo && logo === undefined)} onClick={download}>
            {busy ? t("export.generating") : t("export.downloadFormat", { format: format.name })}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
