import type { ComponentChildren } from "preact";
import { useState } from "preact/hooks";
import { usePanel } from "./usePanel";
import { t } from "../../shared/i18n";
import { Icon } from "./Icon";

/** 底部弹层：点击遮罩或关闭按钮时播放退场动画 */
export function Sheet(props: {
  onClose: () => void;
  title?: string;
  titleAction?: ComponentChildren;
  closeDisabled?: boolean;
  animateEntry?: boolean;
  animateExit?: boolean;
  className?: string;
  children: ComponentChildren;
}) {
  const [animateEntry] = useState(props.animateEntry ?? true);
  const { container, closing, close } = usePanel(props.onClose, props.animateExit);
  return (
    <div
      ref={container}
      class={`backdrop${animateEntry ? " entering" : ""}${closing ? " closing" : ""}`}
      onClick={(e) => !props.closeDisabled && e.target === e.currentTarget && close()}
    >
      <div class={props.className ? `sheet ${props.className}` : "sheet"} role="dialog" aria-label={props.title} inert={closing}>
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
