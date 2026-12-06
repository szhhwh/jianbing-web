import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../shared/i18n";

export type PwaUpdateState = "idle" | "available" | "downloading" | "ready" | "applying" | "failed";

export function usePwaUpdate() {
  const [state, setState] = useState<PwaUpdateState>("idle");
  const apply = useRef<() => void>();

  useEffect(() => {
    if (!import.meta.env.PROD || !("serviceWorker" in navigator)) return;

    const serviceWorkers = navigator.serviceWorker;
    let registration: ServiceWorkerRegistration | undefined;
    let controller = serviceWorkers.controller;
    let installing: ServiceWorker | null = null;
    let downloading = false;
    let reloadAvailable = false;
    let failed = false;
    let applyPath: string | undefined;
    let applyTimer: number | undefined;
    let checking = false;
    let nextCheck = 0;
    let disposed = false;

    function refreshState() {
      if (applyPath !== undefined) setState("applying");
      else if (failed) setState("failed");
      else if (reloadAvailable || (controller && registration?.waiting)) setState("ready");
      else if (controller && installing?.state === "installing") setState(downloading ? "downloading" : "available");
      else setState("idle");
    }

    function onInstallStateChange() {
      if (installing?.state === "redundant" && controller && !registration?.waiting) failed = true;
      refreshState();
    }

    function watchInstall(worker: ServiceWorker | null, alreadyStarted: boolean) {
      if (installing === worker) return;
      installing?.removeEventListener("statechange", onInstallStateChange);
      installing = worker;
      downloading = alreadyStarted;
      failed = false;
      installing?.addEventListener("statechange", onInstallStateChange);
      refreshState();
    }

    function onUpdateFound() {
      watchInstall(registration?.installing ?? null, false);
    }

    function onWorkerMessage(event: MessageEvent) {
      if (event.data === "UPDATE_DOWNLOADING" && event.source === registration?.installing) {
        watchInstall(registration.installing, true);
        downloading = true;
        refreshState();
      }
    }

    function onControllerChange() {
      const previous = controller;
      controller = serviceWorkers.controller;
      if (!controller || controller === previous) return;

      // 只让发起更新且仍停留在原首页的窗口重载。
      const reloadHere = applyPath === location.pathname;
      if (previous || applyPath !== undefined) reloadAvailable = true;
      window.clearTimeout(applyTimer);
      applyPath = undefined;
      failed = false;
      if (reloadHere) location.reload();
      else refreshState();
    }

    function checkForUpdate(retry = false) {
      if (!registration || !navigator.onLine || registration.installing || registration.waiting || checking) return;
      if (!retry && Date.now() < nextCheck) return;

      checking = true;
      nextCheck = Date.now() + 5_000;
      if (retry) {
        failed = false;
        refreshState();
      }
      void registration.update().catch(() => {
        if (!disposed && retry) {
          failed = true;
          refreshState();
        }
      }).finally(() => {
        checking = false;
      });
    }

    function onVisible() {
      if (document.visibilityState === "visible") checkForUpdate();
    }

    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) onVisible();
    }

    function onOnline() {
      nextCheck = 0;
      checkForUpdate();
    }

    function onApplyFailure() {
      window.clearTimeout(applyTimer);
      applyPath = undefined;
      failed = true;
      refreshState();
    }

    apply.current = () => {
      if (applyPath !== undefined) return;
      const waiting = registration?.waiting;
      if (waiting) {
        failed = false;
        applyPath = location.pathname;
        refreshState();
        applyTimer = window.setTimeout(onApplyFailure, 10_000);
        try {
          waiting.postMessage("APPLY_UPDATE");
        } catch {
          onApplyFailure();
        }
      } else if (reloadAvailable) {
        location.reload();
      } else {
        checkForUpdate(true);
      }
    };

    serviceWorkers.addEventListener("controllerchange", onControllerChange);
    serviceWorkers.addEventListener("message", onWorkerMessage);
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("online", onOnline);
    void serviceWorkers.register("/sw.js").then((registered) => {
      if (disposed) return;
      registration = registered;
      registration.addEventListener("updatefound", onUpdateFound);
      watchInstall(registration.installing, true);
      refreshState();
      checkForUpdate();
    }).catch((error) => {
      console.warn(t("update.offlineCacheWarning"), error);
    });

    return () => {
      disposed = true;
      apply.current = undefined;
      window.clearTimeout(applyTimer);
      installing?.removeEventListener("statechange", onInstallStateChange);
      registration?.removeEventListener("updatefound", onUpdateFound);
      serviceWorkers.removeEventListener("controllerchange", onControllerChange);
      serviceWorkers.removeEventListener("message", onWorkerMessage);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("online", onOnline);
    };
  }, []);

  return { state, apply: () => apply.current?.() };
}
