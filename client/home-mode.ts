const HOME_MODE_KEY = "jb:home-mode";

export type HomeMode = "online" | "local";

export function readHomeMode(): HomeMode {
  try {
    return localStorage.getItem(HOME_MODE_KEY) === "local" ? "local" : "online";
  } catch {
    return "online";
  }
}

export function writeHomeMode(mode: HomeMode) {
  try {
    localStorage.setItem(HOME_MODE_KEY, mode);
  } catch {
    // 本地存储不可用时，首页切换仍然可以正常工作。
  }
}
