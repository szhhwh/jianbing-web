import { step, type BoardSize, type Orientation } from "../../shared/rules";

export const CELL = 44;

export function fixedBoardZoom(size: BoardSize, width: number, height: number) {
  return Math.min(1.4, Math.max(64, width - 40) / (size.width * CELL), Math.max(64, height - 40) / (size.height * CELL));
}

export function newLinePosition(center: { x: number; y: number }, length: number, orientation: Orientation, size?: BoardSize) {
  const [dx, dy] = step(orientation);
  const grab = Math.floor((length - 1) / 2);
  const start = (index: number, direction: number, limit?: number) => {
    const anchor = index - direction * grab;
    const span = direction * (length - 1);
    if (!limit || Math.abs(span) >= limit) return anchor;
    return Math.max(0, -span, Math.min(anchor, limit - 1 - Math.max(0, span)));
  };
  return { x: start(center.x, dx, size?.width), y: start(center.y, dy, size?.height), grab };
}
