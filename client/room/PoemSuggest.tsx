// 诗句提示：根据输入框里的字列出可能想写的诗句
import { useEffect, useRef, useState } from "preact/hooks";
import type { PoemSuggestion } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import { api, errMsg } from "../api";
import { haptic } from "../ui/motion";
import { suggestGuestPoems } from "./guest-poems";

const HAN = /^\p{Script=Han}$/u;
const PREF_KEY = "jb:suggest";
const cache = new Map<string, PoemSuggestion[]>();

/** 提示开关（默认开启，记在本机） */
export function useSuggestPref(): [boolean, (on: boolean) => void] {
  const [on, setOn] = useState(() => {
    try {
      return localStorage.getItem(PREF_KEY) !== "0";
    } catch {
      return true;
    }
  });
  return [
    on,
    (v: boolean) => {
      setOn(v);
      try {
        localStorage.setItem(PREF_KEY, v ? "1" : "0");
      } catch {
        // 设置在当前页面依然生效。
      }
    },
  ];
}

export function SuggestToggle(props: { on: boolean; onChange: (on: boolean) => void }) {
  return (
    <button
      type="button"
      class="sg-toggle"
      aria-pressed={props.on}
      aria-label={t("board.suggestToggleAria")}
      // 不抢输入框焦点，避免键盘收起
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => {
        haptic("light");
        props.onChange(!props.on);
      }}
    >
      <svg class="sg-bulb" viewBox="0 0 32 32" aria-hidden="true">
        <path class="sg-bulb-rays" d="M16 2v2.5M6 6l2 2m18-2-2 2M3 14h3m20 0h3" />
        <path
          class="sg-bulb-glass"
          d="M13.5 21.5c0-3.5-3.5-4-3.5-8a6 6 0 1 1 12 0c0 4-3.5 4.5-3.5 8Z"
        />
        <path d="M13.5 25h5m-4 3h3" />
      </svg>
    </button>
  );
}

function hanOf(s: string) {
  return Array.from(s.normalize("NFC")).filter((c) => HAN.test(c));
}

async function fetchSuggest(q: string, must: string, signal: AbortSignal): Promise<PoemSuggestion[]> {
  const key = `${q}|${must}`;
  const hit = cache.get(key);
  if (hit) return hit;
  const { items } = await api<{ items: PoemSuggestion[] }>(
    `/api/poems/suggest?q=${encodeURIComponent(q)}&c=${encodeURIComponent(must)}`,
    { signal },
  );
  if (!Array.isArray(items)) throw new Error(t("board.suggestUnavailable"));
  if (cache.size > 200) cache.delete(cache.keys().next().value!);
  cache.set(key, items);
  return items;
}

export function PoemSuggest(props: {
  guest: boolean;
  text: string;
  /** 接字时必须包含的字 */
  must: string | null;
  /** 输入内容等于它时不显示列表（刚选中的句子 / 改字时的原句） */
  hideFor: string;
  onPick: (text: string) => void;
}) {
  const chars = hanOf(props.text).slice(0, 20);
  const q = chars.join("");
  const must = props.must ?? "";
  const active = (q.length > 0 || must.length > 0) && !(props.hideFor && q === props.hideFor);

  const key = `${props.guest ? "guest" : "online"}:${q}|${must}`;
  const [result, setResult] = useState<{ key: string; items: PoemSuggestion[]; error?: string }>();
  const current = result?.key === key ? result : undefined;
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    const ctrl = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const items = props.guest ? await suggestGuestPoems(q, must) : await fetchSuggest(q, must, ctrl.signal);
        if (!ctrl.signal.aborted) setResult({ key, items });
      } catch (error) {
        if (!ctrl.signal.aborted) setResult({ key, items: [], error: props.guest ? t("board.suggestGuestUnavailable") : errMsg(error) });
      }
    }, 140);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [key, active]);

  // 换了一批结果时滚回顶部
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [key]);

  if (!active) return null;

  const mark = new Set(chars);
  if (must) mark.add(must);

  return (
    <div class={`suggest ${current ? "" : "loading"}`} role="listbox" aria-label={t("board.suggestListAria")}>
      <div class="suggest-list" ref={listRef}>
        {current?.items.map((it, i) => (
          <button
            type="button"
            role="option"
            class="suggest-item"
            key={`${key}:${it.text}`}
            style={{ animationDelay: `${Math.min(i, 8) * 22}ms` }}
            onPointerDown={(e) => e.preventDefault()}
            onClick={() => {
              haptic("light");
              props.onPick(it.text);
            }}
          >
            <span class="suggest-text">
              {Array.from(it.text).map((c, j) => (mark.has(c) ? <b key={j}>{c}</b> : c))}
            </span>
            <span class="suggest-src">
              {it.author}《{it.title}》
            </span>
          </button>
        ))}
        {current && !current.error && current.items.length === 0 && (
          <div class="suggest-empty">{t("board.suggestEmpty")}</div>
        )}
        {current?.error && <div class="suggest-empty" role="alert">{current.error}</div>}
        {!current && <div class="suggest-empty" role="status">{t("board.suggestLoading")}</div>}
      </div>
    </div>
  );
}
