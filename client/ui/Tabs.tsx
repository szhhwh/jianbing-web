// 分段选项卡：首页模式切换、房间列表、盘面尺寸共用。
// 选中态由一枚滑块承担，切换时滑块滑到新位置，文字颜色同步过渡。
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef } from "preact/hooks";

export type TabItem<K extends string> = { key: K; label: ComponentChildren };

export function Tabs<K extends string>(props: {
  items: readonly TabItem<K>[];
  active: K;
  onPick: (key: K) => void;
  /** 无障碍名称 */
  label: string;
  /** page：导航语义（aria-current）；tab：选项卡语义（role="tab" + aria-selected） */
  kind?: "tab" | "page";
  /** 附加类名，用于外边距等上下文差异 */
  class?: string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const thumb = useRef<HTMLSpanElement>(null);
  const page = props.kind === "page";

  function place() {
    const active = root.current?.querySelector<HTMLElement>("[data-active]");
    const el = thumb.current;
    if (!active || !el) return;
    el.style.transform = `translateX(${active.offsetLeft}px)`;
    el.style.width = `${active.offsetWidth}px`;
  }

  // 每次渲染后重新定位：选中项变了、文字变了，或容器从隐藏变为显示
  useLayoutEffect(place);
  // 视口变化、字体加载完成导致按钮宽度变化时跟随
  useEffect(() => {
    const container = root.current;
    if (!container) return;
    const observer = new ResizeObserver(place);
    observer.observe(container);
    return () => observer.disconnect();
  }, []);

  const buttons = props.items.map((item) => {
    const on = item.key === props.active;
    return (
      <button
        key={item.key}
        type="button"
        role={page ? undefined : "tab"}
        aria-selected={page ? undefined : on}
        aria-current={page && on ? "page" : undefined}
        data-active={on ? "" : undefined}
        onClick={() => props.onPick(item.key)}
      >
        {item.label}
      </button>
    );
  });
  const cls = props.class ? `tabs ${props.class}` : "tabs";
  const content = (
    <>
      <span ref={thumb} class="tabs-thumb" aria-hidden="true" />
      {buttons}
    </>
  );
  return page ? (
    <nav ref={root} class={cls} aria-label={props.label}>
      {content}
    </nav>
  ) : (
    <div ref={root} class={cls} role="tablist" aria-label={props.label}>
      {content}
    </div>
  );
}
