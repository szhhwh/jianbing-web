import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { trackViewportOcclusion } from "../room/viewport";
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
  const [finishClose, setFinishClose] = useState<() => void>();
  const backdropRef = useRef<HTMLDivElement>(null);
  const sheetRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const backdrop = backdropRef.current!;
    return trackViewportOcclusion(backdrop, backdrop);
  }, []);
  useLayoutEffect(() => {
    if (!finishClose) return;
    const animations = [
      ...(backdropRef.current?.getAnimations?.() ?? []),
      ...(sheetRef.current?.getAnimations?.() ?? []),
    ];
    let mounted = true;
    void Promise.allSettled(animations.map((animation) => animation.finished)).then(() => {
      if (mounted) finishClose();
    });
    return () => { mounted = false; };
  }, [finishClose]);
  const close = () => {
    if (finishClose || props.closeDisabled) return;
    if (props.animateExit === false) props.onClose();
    else setFinishClose(() => props.onClose);
  };
  return (
    <div
      ref={backdropRef}
      class={`backdrop${animateEntry ? " entering" : ""}${finishClose ? " closing" : ""}`}
      onClick={(e) => e.target === e.currentTarget && close()}
    >
      <div ref={sheetRef} class={props.className ? `sheet ${props.className}` : "sheet"} role="dialog" aria-label={props.title} inert={!!finishClose}>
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
