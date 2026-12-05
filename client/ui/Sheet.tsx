import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";

/** 底部弹层：点击遮罩或关闭按钮时播放退场动画 */
export function Sheet(props: { onClose: () => void; title?: string; children: ComponentChildren }) {
  const [closing, setClosing] = useState(false);
  const close = () => {
    if (closing) return;
    setClosing(true);
    setTimeout(props.onClose, 200);
  };
  return (
    <div class={`backdrop ${closing ? "closing" : ""}`} onClick={(e) => e.target === e.currentTarget && close()}>
      <div class="sheet" role="dialog">
        <div class="sheet-grip" />
        {props.title && (
          <div class="sheet-title">
            <h2>{props.title}</h2>
            <button class="icon-btn" aria-label="关闭" onClick={close}>
              ✕
            </button>
          </div>
        )}
        {props.children}
      </div>
    </div>
  );
}
