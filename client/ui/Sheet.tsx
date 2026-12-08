import type { ComponentChildren } from "preact";
import { useEffect, useRef, useState } from "preact/hooks";
import { trackViewportOcclusion } from "../room/viewport";
import { useRoute } from "../router";
import { t } from "../../shared/i18n";
import { Icon } from "./Icon";

/** 底部弹层：点击遮罩或关闭按钮时播放退场动画 */
export function Sheet(props: {
  onClose: () => void;
  title?: string;
  titleAction?: ComponentChildren;
  closeDisabled?: boolean;
  className?: string;
  children: ComponentChildren;
}) {
  const { returningToPanel } = useRoute();
  const [animateEntry] = useState(!returningToPanel);
  const [closing, setClosing] = useState(false);
  const backdropRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const backdrop = backdropRef.current!;
    return trackViewportOcclusion(backdrop, backdrop);
  }, []);
  const close = () => {
    if (closing || props.closeDisabled) return;
    setClosing(true);
    setTimeout(props.onClose, 200);
  };
  return (
    <div
      ref={backdropRef}
      class={`backdrop${animateEntry ? " entering" : ""}${closing ? " closing" : ""}`}
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div class={props.className ? `sheet ${props.className}` : "sheet"} role="dialog" aria-label={props.title}>
        <div class="sheet-grip" />
        {props.title && (
          <div class="sheet-title">
            <h2>{props.title}</h2>
            {props.titleAction && <div class="sheet-title-action">{props.titleAction}</div>}
            <button class="icon-btn" aria-label={t("common.close")} disabled={props.closeDisabled} onClick={close}>
              <Icon name="close" />
            </button>
          </div>
        )}
        {props.children}
      </div>
    </div>
  );
}
