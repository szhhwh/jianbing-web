export function trackViewportOcclusion(container: HTMLElement, focusArea: HTMLElement) {
  const viewport = window.visualViewport;
  if (!viewport) return;

  let frame = 0;
  let settleTimer = 0;

  const update = () => {
    frame = 0;
    const bounds = container.getBoundingClientRect();
    const visibleTop = viewport.offsetTop;
    const visibleBottom = visibleTop + viewport.height;
    const top = Math.max(0, visibleTop - bounds.top);
    const bottom = Math.max(0, bounds.bottom - visibleBottom);
    container.style.setProperty("--viewport-occluded-top", `${top}px`);
    container.style.setProperty("--viewport-occluded-bottom", `${bottom}px`);
  };

  function scheduleUpdate() {
    if (!frame) frame = requestAnimationFrame(update);
  }

  function scheduleSettledUpdate() {
    scheduleUpdate();
    // 某些 WebKit 版本要等键盘动画结束才会更新可视区尺寸。
    clearTimeout(settleTimer);
    settleTimer = window.setTimeout(scheduleUpdate, 350);
  }

  function onFocusChange(event: FocusEvent) {
    if (event.target instanceof HTMLInputElement) scheduleSettledUpdate();
  }

  viewport.addEventListener("resize", scheduleSettledUpdate);
  viewport.addEventListener("scroll", scheduleUpdate);
  window.addEventListener("resize", scheduleSettledUpdate);
  window.addEventListener("scroll", scheduleUpdate);
  window.addEventListener("pageshow", scheduleSettledUpdate);
  focusArea.addEventListener("focusin", onFocusChange);
  focusArea.addEventListener("focusout", onFocusChange);
  update();

  return () => {
    viewport.removeEventListener("resize", scheduleSettledUpdate);
    viewport.removeEventListener("scroll", scheduleUpdate);
    window.removeEventListener("resize", scheduleSettledUpdate);
    window.removeEventListener("scroll", scheduleUpdate);
    window.removeEventListener("pageshow", scheduleSettledUpdate);
    focusArea.removeEventListener("focusin", onFocusChange);
    focusArea.removeEventListener("focusout", onFocusChange);
    cancelAnimationFrame(frame);
    clearTimeout(settleTimer);
  };
}
