import { version } from "../../package.json";
import type { PwaUpdateState } from "../pwa-update";
import { t, zhCN } from "../../shared/i18n";
import { Icon } from "./Icon";

const buildId = document.querySelector<HTMLMetaElement>('meta[name="app-build"]')?.content;

const labels = {
  idle: "",
  available: zhCN.update.available,
  downloading: zhCN.update.downloading,
  ready: zhCN.update.ready,
  applying: zhCN.update.applying,
  failed: zhCN.update.failed,
} satisfies Record<PwaUpdateState, string>;

export function HomeFooter({ state, onApply }: { state: PwaUpdateState; onApply: () => void }) {
  return (
    <footer class="home-footer">
      <details class="home-version">
        <summary class="home-footer-control">
          <span>{t("home.appVersion", { version })}</span>
          <Icon name="chevronDown" size="xs" />
        </summary>
        <div class="home-build">
          {t("home.buildId")} {buildId ? <code>{buildId}</code> : t("home.developmentBuild")}
        </div>
      </details>
      <UpdateIndicator state={state} onApply={onApply} />
    </footer>
  );
}

function UpdateIndicator({ state, onApply }: { state: PwaUpdateState; onApply: () => void }) {
  const actionable = state === "ready" || state === "failed";
  return (
    <div class="home-update">
      <span role="status" aria-atomic="true">
        {actionable ? (
          <span class="home-update-announcement">{state === "ready" ? t("update.readyAnnouncement") : t("update.failedAnnouncement")}</span>
        ) : state !== "idle" && (
          <span class="home-footer-control">
            <UpdateIcon state={state} />
            {labels[state]}
          </span>
        )}
      </span>
      {actionable && (
        <button
          class="home-footer-control"
          type="button"
          aria-label={state === "ready" ? t("update.applyAriaLabel") : undefined}
          onClick={onApply}
        >
          <UpdateIcon state={state} />
          {labels[state]}
        </button>
      )}
    </div>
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
