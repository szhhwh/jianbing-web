import type { PwaUpdateState } from "../pwa-update";
import { Icon } from "./Icon";

const labels = {
  idle: "",
  available: "有新版",
  downloading: "下载中",
  ready: "更新",
  applying: "更新中",
  failed: "重试更新",
} satisfies Record<PwaUpdateState, string>;

export function UpdateIndicator({ state, onApply }: { state: PwaUpdateState; onApply: () => void }) {
  const actionable = state === "ready" || state === "failed";
  return (
    <footer class="home-update">
      <span role="status" class="home-update-status" aria-atomic="true">
        {actionable ? (
          <span class="home-update-announcement">{state === "ready" ? "新版本已就绪" : "更新失败，请重试"}</span>
        ) : state !== "idle" && (
          <span class="home-update-indicator">
            <UpdateIcon state={state} />
            {labels[state]}
          </span>
        )}
      </span>
      {actionable && (
        <button
          class="home-update-indicator"
          type="button"
          aria-label={state === "ready" ? "更新并重启" : undefined}
          onClick={onApply}
        >
          <UpdateIcon state={state} />
          {labels[state]}
        </button>
      )}
    </footer>
  );
}

function UpdateIcon({ state }: { state: Exclude<PwaUpdateState, "idle"> }) {
  if (state === "available") return <Icon name="download" size="xs" />;
  if (state === "downloading" || state === "applying") {
    return <Icon name="spinner" size="xs" class="home-update-spinner" />;
  }
  return (
    <Icon name="refresh" size="xs">
      {state === "ready" && <circle class="home-update-dot" cx="20" cy="3.5" r="3" />}
    </Icon>
  );
}
