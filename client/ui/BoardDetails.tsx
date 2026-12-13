import type { BoardInfo } from "../../shared/protocol";
import { t } from "../../shared/i18n";

const dateFormat = new Intl.DateTimeFormat("zh-CN", { month: "long", day: "numeric" });
const fullDateFormat = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "long", day: "numeric" });
const timeFormat = new Intl.DateTimeFormat("zh-CN", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function dateLabel(timestamp: number, showTime = false): string {
  const now = new Date();
  const date = new Date(timestamp);
  if (showTime && date.toDateString() === now.toDateString()) return t("common.todayAt", { time: timeFormat.format(date) });
  const formatter = date.getFullYear() === now.getFullYear() ? dateFormat : fullDateFormat;
  return formatter.format(date);
}

export function BoardDetails({ board }: { board: BoardInfo }) {
  return (
    <span class="meta board-card-info">
      <span class="name">{board.name}</span>
      <span class="sub">
        {t("common.lineCount", { count: board.lineCount })}
        {" · "}{board.size ? t("boards.dimensions", board.size) : t("boards.unlimited")}
        {board.deduplicateLines && <> · {t("boards.deduplicateEnabled")}</>}
        {board.createdAt !== null && t("boards.createdAt", { date: dateLabel(board.createdAt) })}
      </span>
      {board.savedAt !== null && <span class="sub">{t("boards.savedAt", { date: dateLabel(board.savedAt, true) })}</span>}
    </span>
  );
}
