// 全站统一图标：24×24 网格、描边线条、圆头圆角，颜色跟随 currentColor。
// 尺寸由 styles.css 中的 --icon* 变量控制，随屏幕宽度自动调整。
import type { JSX } from "preact";

const ICONS = {
  chart: () => <path d="M4 20h16M6 16V9m6 7V4m6 12v-5" />,
  search: () => <><circle cx="10" cy="10" r="6.7" /><path d="m15 15 6 6" /></>,
  pin: () => <><path d="M20 10c0 5-8 12-8 12S4 15 4 10a8 8 0 1 1 16 0Z" /><circle cx="12" cy="10" r="2.7" /></>,
  back: () => <path d="M19 12H5m6-6-6 6 6 6" />,
  undo: () => <path d="M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11" />,
  redo: () => <path d="m15 14 5-5-5-5m5 5H9.5a5.5 5.5 0 0 0 0 11H13" />,
  fit: () => (
    <>
      <path d="M4 9V6a2 2 0 0 1 2-2h3m6 0h3a2 2 0 0 1 2 2v3m0 6v3a2 2 0 0 1-2 2h-3m-6 0H6a2 2 0 0 1-2-2v-3" />
      <rect x="9" y="9" width="6" height="6" rx="1" />
    </>
  ),
  more: () => (
    <>
      <circle class="icon-fill" cx="5" cy="12" r="1.9" />
      <circle class="icon-fill" cx="12" cy="12" r="1.9" />
      <circle class="icon-fill" cx="19" cy="12" r="1.9" />
    </>
  ),
  plus: () => <path d="M12 5v14M5 12h14" />,
  minus: () => <path d="M5 12h14" />,
  close: () => <path d="m6 6 12 12M18 6 6 18" />,
  check: () => <path d="m5 12.5 4.5 4.5L19 7.5" />,
  move: () => <path d="M12 3.5v17m-8.5-8.5h17M9.5 6 12 3.5 14.5 6m0 12L12 20.5 9.5 18M6 9.5 3.5 12 6 14.5m12-5 2.5 2.5-2.5 2.5" />,
  rotate: () => (
    <>
      <rect x="3" y="15.5" width="11" height="5.5" rx="1.5" />
      <rect x="15.5" y="3" width="5.5" height="11" rx="1.5" />
      <path d="M5.5 12V9.5a4 4 0 0 1 4-4H12m-2-2.5 2.5 2.5L10 8" />
    </>
  ),
  edit: () => <path d="M4 20h4L19 9a2.83 2.83 0 0 0-4-4L4 16Zm9.5-13.5 4 4" />,
  write: () => <path d="m21 3-7.5 7.5M11.5 8.5l4 4M12.5 11.5c-2.6-1.1-5.6 0-6.4 2.9-.5 1.8-1.1 3.5-3.6 5.1 3.8 1.3 8.6.5 10.4-2.6 1-1.7.9-3.9-.4-5.4Z" />,
  trash: () => <path d="M4 7h16M9 7V4.5h6V7M6 7l1 13h10l1-13m-8 4v5.5m4-5.5v5.5" />,
  bulb: () => (
    <>
      <path class="icon-bulb-rays" d="M12 1.5V3M4.6 4.6l1.1 1.1m12.7-1.1-1.1 1.1M2 10.5h1.5m17 0H22" />
      <path class="icon-bulb-glass" d="M9.5 17c0-2-.9-2.8-1.8-3.8a5 5 0 1 1 8.6 0c-.9 1-1.8 1.8-1.8 3.8Z" />
      <path d="M9.5 19.5h5m-4 2.5h3" />
    </>
  ),
  lock: () => (
    <>
      <rect x="4.5" y="10.5" width="15" height="10" rx="2" />
      <path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" />
    </>
  ),
  image: () => (
    <>
      <rect x="3" y="4" width="18" height="16" rx="2" />
      <circle cx="8.5" cy="9.5" r="1.5" />
      <path d="m21 15-5-5L5 20" />
    </>
  ),
  settings: () => (
    <>
      <path d="M4 7h8m5 0h3M4 17h3m5 0h8" />
      <circle cx="14.5" cy="7" r="2.5" />
      <circle cx="9.5" cy="17" r="2.5" />
    </>
  ),
  chevronDown: () => <path d="m6 9 6 6 6-6" />,
  chevronRight: () => <path d="m9 6 6 6-6 6" />,
  arrowRight: () => <path d="M5 12h14m-6-6 6 6-6 6" />,
  arrowDown: () => <path d="M12 5v14m-6-6 6 6 6-6" />,
  download: () => <path d="M12 4v11m-4.5-4.5L12 15l4.5-4.5M4 15v3a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-3" />,
  spinner: () => (
    <>
      <circle class="icon-track" cx="12" cy="12" r="8" />
      <path d="M12 4a8 8 0 0 1 8 8" />
    </>
  ),
  refresh: () => <path d="M20 12a8 8 0 1 1-2.34-5.66M20 3.5V9h-5.5" />,
} satisfies Record<string, () => JSX.Element>;

export type IconName = keyof typeof ICONS;

/**
 * size：md 为工具按钮的标准尺寸，sm 用于文字按钮内，xs 用于行内指示（箭头、下拉）。
 * 图标默认对读屏隐藏，可点击的图标按钮需要在按钮上提供 aria-label。
 */
export function Icon(props: { name: IconName; size?: "md" | "sm" | "xs"; class?: string; children?: JSX.Element | false }) {
  const size = props.size ?? "md";
  return (
    <svg
      class={`icon icon-${size}${props.class ? ` ${props.class}` : ""}`}
      viewBox="0 0 24 24"
      aria-hidden="true"
      focusable="false"
    >
      {ICONS[props.name]()}
      {props.children}
    </svg>
  );
}
