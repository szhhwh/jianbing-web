// 诗句提示：根据输入框里的字列出可能想写的诗句
import { useEffect, useRef, useState } from "preact/hooks";
import type { PoemSuggestion } from "../../shared/protocol";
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
      class={`sg-toggle ${props.on ? "on" : ""}`}
      aria-pressed={props.on}
      aria-label="诗句提示"
      // 不抢输入框焦点，避免键盘收起
      onPointerDown={(e) => e.preventDefault()}
      onClick={() => {
        haptic("light");
        props.onChange(!props.on);
      }}
    >
      <span class="sg-dot" />提示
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
  const res = await fetch(`/api/poems/suggest?q=${encodeURIComponent(q)}&c=${encodeURIComponent(must)}`, {
    credentials: "same-origin",
    signal,
  });
  if (!res.ok) throw new Error(String(res.status));
  const { items } = (await res.json()) as { items: PoemSuggestion[] };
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

  const [items, setItems] = useState<PoemSuggestion[]>([]);
  const [shownKey, setShownKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!active) return;
    const key = `${q}|${must}`;
    const cached = props.guest ? undefined : cache.get(key);
    if (cached) {
      setItems(cached);
      setShownKey(key);
      setFailed(false);
      return;
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      setLoading(true);
      const request = props.guest
        ? suggestGuestPoems(q, must)
        : fetchSuggest(q, must, ctrl.signal);
      request
        .then((r) => {
          if (ctrl.signal.aborted) return;
          setItems(r);
          setShownKey(key);
          setFailed(false);
        })
        .catch(() => !ctrl.signal.aborted && setFailed(true))
        .finally(() => !ctrl.signal.aborted && setLoading(false));
    }, 140);
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [q, must, active, props.guest]);

  // 换了一批结果时滚回顶部
  useEffect(() => {
    listRef.current?.scrollTo({ top: 0 });
  }, [shownKey]);

  if (!active) return null;

  const mark = new Set(chars);
  if (must) mark.add(must);

  return (
    <div class={`suggest ${loading ? "loading" : ""}`} role="listbox" aria-label="诗句提示">
      <div class="suggest-list" ref={listRef}>
        {items.map((it, i) => (
          <button
            type="button"
            role="option"
            class="suggest-item"
            key={`${shownKey}:${it.text}`}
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
        {!loading && !failed && items.length === 0 && shownKey === `${q}|${must}` && (
          <div class="suggest-empty">诗词库里没有找到，自己写一句吧</div>
        )}
        {failed && items.length === 0 && <div class="suggest-empty">提示暂时不可用</div>}
        {loading && items.length === 0 && <div class="suggest-empty">查找中…</div>}
      </div>
    </div>
  );
}
