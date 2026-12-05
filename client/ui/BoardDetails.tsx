import type { BoardInfo } from "../../shared/protocol";

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });
const fullDateFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function dateLabel(timestamp: number, showTime = false): string {
  const now = new Date();
  const date = new Date(timestamp);
  if (showTime && date.toDateString() === now.toDateString()) return `今天 ${timeFormat.format(date)}`;
  const formatter = date.getFullYear() === now.getFullYear() ? dateFormat : fullDateFormat;
  return formatter.format(date);
}

export function BoardDetails({ board }: { board: BoardInfo }) {
  return (
    <span class="meta board-card-info">
      <span class="name">{board.name}</span>
      <span class="sub">
        {board.lineCount} 句
        {board.createdAt !== null && ` · 创建于 ${dateLabel(board.createdAt)}`}
      </span>
      {board.savedAt !== null && <span class="sub">最近保存 {dateLabel(board.savedAt, true)}</span>}
    </span>
  );
}
