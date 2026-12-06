import type { PwaUpdateState } from "../pwa-update";
import { t, zhCN } from "../../shared/i18n";
import { Icon } from "./Icon";

const labels = {
  idle: "",
  available: zhCN.update.available,
  downloading: zhCN.update.downloading,
  ready: zhCN.update.ready,
  applying: zhCN.update.applying,
  failed: zhCN.update.failed,
} satisfies Record<PwaUpdateState, string>;

export function UpdateIndicator({ state, onApply }: { state: PwaUpdateState; onApply: () => void }) {
  const actionable = state === "ready" || state === "failed";
  return (
    <footer class="home-update">
      <span role="status" class="home-update-status" aria-atomic="true">
        {actionable ? (
          <span class="home-update-announcement">{state === "ready" ? t("update.readyAnnouncement") : t("update.failedAnnouncement")}</span>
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
          aria-label={state === "ready" ? t("update.applyAriaLabel") : undefined}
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
