import type { Line } from "../../shared/protocol";
import { buildGrid, isReversed, lineBounds, step } from "../../shared/rules";
import { t, zhCN } from "../../shared/i18n";
import { BOARD_FONT, hashHue } from "./appearance";

export const EXPORT_FORMATS = [
  { name: "PNG", mime: "image/png", extension: "png", hint: zhCN.export.formats.PNG.hint },
  { name: "JPEG", mime: "image/jpeg", extension: "jpg", hint: zhCN.export.formats.JPEG.hint },
  { name: "WebP", mime: "image/webp", extension: "webp", hint: zhCN.export.formats.WebP.hint },
] as const;

export type ExportFormat = (typeof EXPORT_FORMATS)[number];

export type BoardExportSnapshot = {
  title: string;
  lines: readonly Line[];
  date: number;
};

type ImageOptions = {
  title: string;
  logo: HTMLImageElement | null;
  showCount: boolean;
  dateLabel: string;
};

const PAD = 32;
const BOARD_TOP = 101;
const FOOTER = 59;
const CELL_SIZE = 52;
const MAX_BITMAP_PIXELS = 64 * 1024 * 1024;
const MAX_BITMAP_EDGE = 32_767;
const MAX_WEBP_EDGE = 16_383;

export function prepareBoardImage(lines: readonly Line[]) {
  let left = Infinity;
  let top = Infinity;
  let right = -Infinity;
  let bottom = -Infinity;
  const bands = lines.map((line) => {
    const bounds = lineBounds(line);
    left = Math.min(left, bounds.x0);
    top = Math.min(top, bounds.y0);
    right = Math.max(right, bounds.x1);
    bottom = Math.max(bottom, bounds.y1);
    const [dx, dy] = step(line.o);
    return { ...bounds, x: line.x, y: line.y, dx, dy, reversed: isReversed(line.o), hue: hashHue(line.authorId) };
  });
  left -= 1;
  top -= 1;
  const columns = right - left + 2;
  const rows = bottom - top + 2;
  const frameWidth = Math.max(412, columns * CELL_SIZE);
  const frameHeight = Math.max(136, rows * CELL_SIZE);
  const gridLeft = PAD + (frameWidth - columns * CELL_SIZE) / 2;
  const gridTop = BOARD_TOP + (frameHeight - rows * CELL_SIZE) / 2;
  const cells = Array.from(buildGrid(lines), ([key, cell]) => {
    const comma = key.indexOf(",");
    return {
      x: gridLeft + (Number(key.slice(0, comma)) - left + 0.5) * CELL_SIZE,
      y: gridTop + (Number(key.slice(comma + 1)) - top + 0.5) * CELL_SIZE,
      ch: cell.ch,
      shared: cell.ids.length > 1,
    };
  });
  return {
    width: frameWidth + PAD * 2, height: BOARD_TOP + frameHeight + FOOTER, frameWidth, frameHeight,
    gridLeft, gridTop, left, top, columns, rows, cells, bands,
  };
}

type BoardImage = ReturnType<typeof prepareBoardImage>;

export function boardImageSize(board: BoardImage, scale: number) {
  return {
    width: Math.round(board.width * scale),
    height: Math.round(board.height * scale),
  };
}

export function boardImageSizeError({ width, height }: ReturnType<typeof boardImageSize>, format: ExportFormat) {
  const longEdge = Math.max(width, height);
  if (longEdge > MAX_BITMAP_EDGE || width * height > MAX_BITMAP_PIXELS) {
    return t("export.sizeTooLarge");
  }
  if (format.mime === "image/webp" && longEdge > MAX_WEBP_EDGE) {
    return t("export.webpTooLarge");
  }
  return "";
}

function drawGrid(ctx: CanvasRenderingContext2D, board: BoardImage) {
  ctx.beginPath();
  for (let column = 0; column <= board.columns; column++) {
    const x = board.gridLeft + column * CELL_SIZE;
    ctx.moveTo(x, board.gridTop);
    ctx.lineTo(x, board.gridTop + board.rows * CELL_SIZE);
  }
  for (let row = 0; row <= board.rows; row++) {
    const y = board.gridTop + row * CELL_SIZE;
    ctx.moveTo(board.gridLeft, y);
    ctx.lineTo(board.gridLeft + board.columns * CELL_SIZE, y);
  }
  ctx.lineWidth = 0.8;
  ctx.strokeStyle = "rgba(120,96,70,0.18)";
  ctx.stroke();
}

function drawPoems(ctx: CanvasRenderingContext2D, board: BoardImage) {
  const cell = CELL_SIZE;
  for (const band of board.bands) {
    const x = board.gridLeft + (band.x0 - board.left + 0.07) * cell;
    const y = board.gridTop + (band.y0 - board.top + 0.07) * cell;
    const width = (band.x1 - band.x0 + 0.86) * cell;
    const height = (band.y1 - band.y0 + 0.86) * cell;
    ctx.beginPath();
    ctx.roundRect(x, y, width, height, cell * 0.24);
    ctx.fillStyle = `hsla(${band.hue}, 38%, 42%, 0.20)`;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = `hsla(${band.hue}, 38%, 40%, 0.46)`;
    ctx.stroke();
  }

  ctx.textAlign = "center";
  ctx.font = `600 ${cell * 0.6}px ${BOARD_FONT}`;
  for (const { x, y, ch, shared } of board.cells) {
    if (shared) {
      ctx.beginPath();
      ctx.arc(x, y, cell * 0.37, 0, Math.PI * 2);
      ctx.strokeStyle = "rgba(181,65,44,0.48)";
      ctx.stroke();
    }
    ctx.fillStyle = "#2b2622";
    ctx.fillText(ch, x, y + cell * 0.02);
  }

  ctx.fillStyle = "#864f39";
  for (const band of board.bands) {
    if (!band.reversed) continue;
    const x = board.gridLeft + (band.x - board.left + 0.5 - band.dx * 0.44) * cell;
    const y = board.gridTop + (band.y - board.top + 0.5 - band.dy * 0.44) * cell;
    const size = cell * 0.08;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.lineTo(x + (-band.dx + band.dy) * size, y + (-band.dy - band.dx) * size);
    ctx.lineTo(x + (-band.dx - band.dy) * size, y + (-band.dy + band.dx) * size);
    ctx.closePath();
    ctx.fill();
  }
}

export function drawBoardImage(canvas: HTMLCanvasElement, board: BoardImage, options: ImageOptions, scale: number) {
  const size = boardImageSize(board, scale);
  canvas.width = size.width;
  canvas.height = size.height;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error(t("export.canvasContextError"));

  ctx.fillStyle = "#fffaf0";
  ctx.fillRect(0, 0, size.width, size.height);
  ctx.scale(scale, scale);
  ctx.textBaseline = "middle";
  ctx.textAlign = "left";
  ctx.font = `700 43px ${BOARD_FONT}`;
  ctx.fillStyle = "#2b2622";
  ctx.fillText(options.title, PAD, 56, board.frameWidth - (options.logo ? 142 : 0));
  if (options.logo) {
    const logoLeft = board.width - PAD - 112;
    ctx.drawImage(options.logo, logoLeft, 43, 26, 26);
    ctx.font = "600 15px system-ui, sans-serif";
    ctx.fillStyle = "#725e49";
    ctx.fillText(t("app.name"), logoLeft + 35, 56);
  }

  ctx.beginPath();
  ctx.roundRect(PAD, BOARD_TOP, board.frameWidth, board.frameHeight, 8);
  ctx.fillStyle = "#f6eee0";
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = "#d5c3a9";
  ctx.stroke();
  if (CELL_SIZE * scale >= 3) drawGrid(ctx, board);
  drawPoems(ctx, board);

  const meta = [options.showCount ? t("common.lineCount", { count: board.bands.length }) : "", options.dateLabel].filter(Boolean).join(" · ");
  ctx.textAlign = "right";
  ctx.font = "19px system-ui, sans-serif";
  ctx.fillStyle = "#725e49";
  ctx.fillText(meta, board.width - PAD, board.height - 30);
}

export function supportedExportFormats() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = 1;
  return EXPORT_FORMATS.filter(({ mime }) => canvas.toDataURL(mime).startsWith(`data:${mime};`));
}

export function downloadBoardImage(canvas: HTMLCanvasElement, title: string, format: ExportFormat) {
  return new Promise<void>((resolve, reject) => {
    canvas.toBlob((blob) => {
      if (!blob || blob.type !== format.mime) {
        reject(new Error(t("export.unsupportedFormatError")));
        return;
      }
      const name = title.replace(/[\\/:*?"<>|]/g, "_").replace(/^[.\s]+|[.\s]+$/g, "");
      const url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = `${name || t("export.defaultFileName")}.${format.extension}`;
      document.body.append(link);
      try {
        link.click();
        resolve();
      } catch (error) {
        reject(error);
      } finally {
        link.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60_000);
      }
    }, format.mime, 0.92);
  });
}
