import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { LIMITS } from "../../shared/protocol";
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
      setError("当前浏览器无法生成这张图片，请切换文件格式或清晰度后重试。");
    } finally {
      canvas.width = canvas.height = 0;
      setBusy(false);
    }
  }

  return (
    <Sheet title="导出盘面" className="board-export-sheet" onClose={onClose} closeDisabled={busy}>
      <div class="board-export-layout">
        <section class="board-export-preview" aria-label="图片预览">
          <div class="board-export-preview-bar">
            <strong>完整盘面</strong>
            <span>{size.width} × {size.height} px</span>
          </div>
          <div class="board-export-image">
            <canvas ref={preview} role="img" aria-label={`完整盘面预览，${imageTitle}`} />
          </div>
        </section>
        <div class="board-export-settings">
          <div class="field">
            <label for="board-export-title">图片标题</label>
            <input
              id="board-export-title"
              class="input"
              placeholder={snapshot.title}
              value={title}
              maxLength={LIMITS.boardNameMax * 2}
              onInput={(event) => setTitle(event.currentTarget.value)}
            />
          </div>
          <div class="board-export-checks" role="group" aria-label="附加信息">
            <label><input type="checkbox" checked={showLogo && logo !== null} disabled={logo === null} onChange={() => setShowLogo(!showLogo)} />Logo</label>
            <label><input type="checkbox" checked={showCount} onChange={() => setShowCount(!showCount)} />句数</label>
            <label><input type="checkbox" checked={showDate} onChange={() => setShowDate(!showDate)} />日期</label>
          </div>
          {logo === null && <p class="hint">Logo 暂时无法加载。</p>}
          <div class="board-export-file-options">
            <div class="field">
              <label for="board-export-format">文件格式</label>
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
              <label for="board-export-resolution">清晰度</label>
              <select
                id="board-export-resolution"
                class="input"
                value={scale}
                onChange={(event) => setScale(Number(event.currentTarget.value))}
              >
                <option value={1}>标准</option>
                <option value={1.5}>高清</option>
                <option value={2}>超清</option>
              </select>
            </div>
          </div>
          <p class="hint">{format.hint}</p>
          {(sizeError || error) && <p class="error" role="alert">{sizeError || error}</p>}
          <button class="btn primary block" disabled={busy || !!sizeError || (showLogo && logo === undefined)} onClick={download}>
            {busy ? "正在生成图片…" : `下载 ${format.name}`}
          </button>
        </div>
      </div>
    </Sheet>
  );
}
