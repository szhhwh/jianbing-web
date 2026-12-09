const SIZE = 192;
const COLUMN = SIZE / 7;
const ROW = SIZE / 6;
let canReuse: boolean | undefined;

/** A bitmap draw can split the native paint batch and change how antialiasing blends. */
export function canReuseBoardRaster() {
  if (canReuse !== undefined) return canReuse;
  try {
    const direct = context();
    const restored = context();
    const snapshot = context();
    paintPaper(direct);
    paintOverlay(direct);
    paintPaper(restored);
    snapshot.drawImage(restored.canvas, 0, 0);
    restored.drawImage(snapshot.canvas, 0, 0);
    paintOverlay(restored);
    const reference = direct.getImageData(0, 0, SIZE, SIZE).data;
    const actual = restored.getImageData(0, 0, SIZE, SIZE).data;
    canReuse = reference.every((byte, index) => byte === actual[index]);
  } catch {
    // Canvas readback may be restricted by the browser.
    canReuse = false;
  }
  return canReuse;
}

function context() {
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  return canvas.getContext("2d")!;
}

function paintPaper(ctx: CanvasRenderingContext2D) {
  ctx.fillStyle = "#f4eee2";
  ctx.fillRect(0, 0, SIZE, SIZE);
  ctx.strokeStyle = "rgba(181,65,44,0.32)";
  for (let i = 0; i < 6; i++) {
    const x = COLUMN * (1 / 3 + i);
    ctx.fillStyle = i % 2 ? "rgba(181,65,44,0.11)" : "rgba(92,121,82,0.10)";
    ctx.fillRect(x, ROW * 1.13, COLUMN * 1.17, ROW * 3.16);
    ctx.strokeRect(x, ROW * 1.13, COLUMN * 1.17, ROW * 3.16);
  }
}

function paintOverlay(ctx: CanvasRenderingContext2D) {
  ctx.save();
  ctx.shadowColor = "rgba(70,40,15,0.37)";
  ctx.shadowBlur = 15.8;
  ctx.shadowOffsetY = 6.73;
  ctx.fillStyle = "#e3efe4";
  for (let i = 0; i < 5; i++) {
    ctx.beginPath();
    ctx.arc(COLUMN * (0.33 + i), ROW * 2.4, COLUMN * 0.9, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  ctx.strokeStyle = "rgba(181,65,44,0.85)";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(COLUMN * 3.333, ROW * 2.54, COLUMN * 0.9, 0, Math.PI * 1.6);
  ctx.stroke();
}
