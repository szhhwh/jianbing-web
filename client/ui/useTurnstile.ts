import { useEffect, useRef, useState } from "preact/hooks";
import { t } from "../../shared/i18n";
import { api, errMsg } from "../api";

interface TurnstileApi {
  render(container: HTMLElement, options: {
    sitekey: string;
    language: "zh-cn";
    size: "compact" | "flexible";
    retry: "never";
    "refresh-timeout": "never";
    "response-field": false;
    callback: (token: string) => void;
    "expired-callback": () => void;
    "error-callback": () => boolean;
    "timeout-callback": () => void;
  }): string;
  reset(id: string): void;
  remove(id: string): void;
}

const turnstileWindow = window as Window & { turnstile?: TurnstileApi };
let scriptLoad: Promise<TurnstileApi> | undefined;

function loadTurnstile() {
  scriptLoad ??= new Promise<TurnstileApi>((resolve, reject) => {
    const script = document.createElement("script");
    script.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
    script.async = true;
    const stopListening = () => {
      clearTimeout(timeout);
      script.onerror = null;
      script.onload = null;
    };
    const fail = () => {
      stopListening();
      script.remove();
      scriptLoad = undefined;
      reject(new Error(t("turnstile.loadFailed")));
    };
    const timeout = setTimeout(fail, 12_000);
    script.onerror = fail;
    script.onload = () => {
      if (!turnstileWindow.turnstile) return fail();
      stopListening();
      resolve(turnstileWindow.turnstile);
    };
    document.head.append(script);
  });
  return scriptLoad;
}

export function useTurnstile(enabled: boolean) {
  const container = useRef<HTMLDivElement>(null);
  const widget = useRef<{ api: TurnstileApi; id: string }>();
  const [token, setToken] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled || !container.current) return;
    const host = container.current;
    const controller = new AbortController();
    const { signal } = controller;
    let observer: ResizeObserver | undefined;

    async function mount() {
      try {
        const { siteKey } = await api<{ siteKey: string }>("/api/auth/turnstile", { signal });
        if (signal.aborted) return;
        const turnstile = await loadTurnstile();
        if (signal.aborted) return;
        let size: "compact" | "flexible" | undefined;
        function fail(message: string) {
          if (signal.aborted) return;
          setToken("");
          setError(message);
        }
        function render() {
          const nextSize = host.clientWidth < 300 ? "compact" : "flexible";
          if (nextSize === size) return;
          size = nextSize;
          const current = widget.current;
          if (current) current.api.remove(current.id);
          setToken("");
          setError("");
          const id = turnstile.render(host, {
            sitekey: siteKey,
            language: "zh-cn",
            size,
            retry: "never",
            "refresh-timeout": "never",
            "response-field": false,
            callback: (value) => {
              if (signal.aborted) return;
              setToken(value);
              setError("");
            },
            "expired-callback": () => { if (!signal.aborted) setToken(""); },
            "error-callback": () => {
              fail(t("turnstile.failed"));
              return true;
            },
            "timeout-callback": () => fail(t("turnstile.timeout")),
          });
          widget.current = { api: turnstile, id };
        }
        render();
        observer = new ResizeObserver(render);
        observer.observe(host);
      } catch (err) {
        if (!signal.aborted) setError(errMsg(err));
      } finally {
        if (!signal.aborted) setLoading(false);
      }
    }

    void mount();
    return () => {
      controller.abort();
      observer?.disconnect();
      const current = widget.current;
      widget.current = undefined;
      if (current) current.api.remove(current.id);
      setToken("");
      setError("");
      setLoading(true);
    };
  }, [enabled, attempt]);

  function reset() {
    setToken("");
    setError("");
    const current = widget.current;
    if (current) current.api.reset(current.id);
  }

  function retry() {
    if (widget.current) reset();
    else setAttempt((n) => n + 1);
  }

  return { container, token, loading, error, reset, retry };
}
