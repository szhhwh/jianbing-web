import type { PwaUpdateState } from "../pwa-update";
import { t, zhCN } from "../../shared/i18n";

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
  if (state === "available") {
    return (
      <svg class="home-update-icon" viewBox="0 0 20 20" aria-hidden="true">
        <path d="M10 2.5v9m-3.5-3.5 3.5 3.5 3.5-3.5M3.5 12v3a2 2 0 0 0 2 2h9a2 2 0 0 0 2-2v-3" />
      </svg>
    );
  }
  if (state === "downloading" || state === "applying") {
    return (
      <svg class="home-update-icon home-update-spinner" viewBox="0 0 20 20" aria-hidden="true">
        <circle class="home-update-track" cx="10" cy="10" r="6.5" />
        <path d="M10 3.5a6.5 6.5 0 0 1 6.5 6.5" />
      </svg>
    );
  }
  return (
    <svg class="home-update-icon home-update-refresh" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M17 10a7 7 0 1 0-2.05 4.95M17 4.5V10h-5.5" />
      {state === "ready" && <circle class="home-update-dot" cx="17" cy="3" r="2.4" />}
    </svg>
  );
}
