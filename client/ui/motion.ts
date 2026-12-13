// 动效与触感反馈的公共工具

export const reducedMotion =
  typeof matchMedia !== "undefined" && matchMedia("(prefers-reduced-motion: reduce)").matches;

export function stagger(index: number, kind: "card" | "row" = "row") {
  const delay = kind === "card" ? Math.min(index, 10) * 40 : Math.min(index, 8) * 22;
  return { animationDelay: `${delay}ms` };
}

/** 震动反馈（iOS Safari 不支持时静默忽略） */
export function haptic(kind: "tick" | "light" | "success" | "error") {
  if (reducedMotion || typeof navigator === "undefined" || !navigator.vibrate) return;
  const pattern = { tick: 4, light: 8, success: [10, 40, 16], error: [24, 50, 24] }[kind];
  try {
    navigator.vibrate(pattern);
  } catch {
    // ignore
  }
}

export const ease = {
  outCubic: (t: number) => 1 - Math.pow(1 - t, 3),
  inOutCubic: (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2),
  outBack: (t: number) => {
    const c1 = 1.70158;
    const c3 = c1 + 1;
    return 1 + c3 * Math.pow(t - 1, 3) + c1 * Math.pow(t - 1, 2);
  },
};

export function clamp01(t: number) {
  return t < 0 ? 0 : t > 1 ? 1 : t;
}
