import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { trackViewportOcclusion } from "../room/viewport";
import { useRoute } from "../router";

export function afterMotion(element: HTMLElement, finish: () => void) {
  const animations = element.getAnimations?.() ?? [];
  let cancelled = false;
  void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
    if (!cancelled) finish();
  });
  return () => { cancelled = true; };
}

export function usePanel(onClose: () => void, animateExit = true) {
  const container = useRef<HTMLDivElement>(null);
  const { panel } = useRoute();
  const [finish, setFinish] = useState<() => void>();
  useLayoutEffect(() => setFinish(undefined), [panel]);
  useEffect(() => {
    const element = container.current!;
    return trackViewportOcclusion(element, element);
  }, []);
  useLayoutEffect(() => {
    if (finish) return afterMotion(container.current!, finish);
  }, [finish]);
  const close = () => {
    if (finish) return;
    if (animateExit) setFinish(() => onClose);
    else onClose();
  };
  return { container, closing: !!finish, close };
}
