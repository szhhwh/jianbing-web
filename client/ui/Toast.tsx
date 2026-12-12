import { useEffect, useState } from "preact/hooks";
import { useRoute } from "../router";

type Action = { label: string; run: () => void };
type ToastItem = { id: number; msg: string; kind: "info" | "error"; action?: Action; leaving?: boolean };
let push: (msg: string, kind?: "info" | "error", action?: Action) => void = () => {};

export function toast(msg: string, kind: "info" | "error" = "info", action?: Action) {
  push(msg, kind, action);
}

export function Toasts() {
  const [items, setItems] = useState<ToastItem[]>([]);
  const { panels } = useRoute();
  const viewingBoard = panels.some((panel) => panel.kind === "board-preview");
  useEffect(() => {
    let id = 0;
    const dismiss = (tid: number) => {
      setItems((xs) => xs.map((x) => (x.id === tid ? { ...x, leaving: true } : x)));
      setTimeout(() => setItems((xs) => xs.filter((x) => x.id !== tid)), 220);
    };
    push = (msg, kind = "info", action) => {
      const item = { id: ++id, msg, kind, action };
      setItems((xs) => [...xs.filter((x) => x.msg !== msg), item].slice(-3));
      setTimeout(() => dismiss(item.id), action ? 5000 : kind === "error" ? 2800 : 2400);
    };
  }, []);
  return (
    <div class="toasts" aria-live="polite">
      {items.map((t) => (
        <div key={t.id} class={`toast ${t.kind} ${t.leaving ? "leaving" : ""} ${t.action ? "with-action" : ""}`}>
          <span>{t.msg}</span>
          {t.action && !viewingBoard && (
            <button
              onClick={() => {
                t.action!.run();
                setItems((xs) => xs.filter((x) => x.id !== t.id));
              }}
            >
              {t.action.label}
            </button>
          )}
        </div>
      ))}
    </div>
  );
}
