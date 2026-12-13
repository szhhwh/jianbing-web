import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { trackViewportOcclusion } from "../room/viewport";
import { useRoute } from "../router";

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
    if (!finish) return;
    const animations = container.current?.getAnimations?.() ?? [];
    let mounted = true;
    void Promise.allSettled(animations.map(animation => animation.finished)).then(() => {
      if (mounted) finish();
    });
    return () => { mounted = false; };
  }, [finish]);
  const close = () => {
    if (finish) return;
    if (animateExit) setFinish(() => onClose);
    else onClose();
  };
  return { container, closing: !!finish, close };
}
