import { useLayoutEffect, useRef, useState } from "preact/hooks";
import { t, zhCN } from "../../shared/i18n";
import type { Order, Placement, Scope, searchLines } from "../room/board-stats";
import { ORIENT_LABEL } from "../room/OrientSeg";
import { openPanel } from "../router";
import { Icon } from "../ui/Icon";
import { haptic, stagger } from "../ui/motion";

const labels = zhCN.stats;
const batchSize = 60;
export type CatalogOptions = { scope: Scope; query: string; order: Order };
export type NameOf = (author: string) => string;

function LineRow({ group, search, nameOf, position }: {
  group: Placement[]; search: string; nameOf?: NameOf; position: number;
}) {
  const { line, links } = group[0];
  const authors = nameOf && [...new Set(group.map(item => item.line.authorId))].map(nameOf).join("、");
  const enter = position < 9;
  return (
    <button class={`poem-row stats-line${enter ? " row-enter" : ""}`} style={enter ? stagger(position) : undefined}
      onClick={() => {
        haptic("light");
        openPanel({ kind: "board-locate", lineId: line.id, fromCatalog: true });
      }}>
      <span class="stats-line-body">
        <span class="poem-text">
          {search ? line.text.split(search).map((part, index) => <>{index > 0 && <mark>{search}</mark>}{part}</>) : line.text}
        </span>
        {group.length > 1 && <span class="badge accent">×{group.length}</span>}
        <span class="hint">
          {authors && `${authors} · `}
          {group.length > 1 ? t("stats.places", { count: group.length }) : `${ORIENT_LABEL[line.o]} · ${t("stats.links", { count: links })}`}
        </span>
      </span>
      <Icon name="pin" size="sm" />
    </button>
  );
}

export function StatsCatalog({ hits, empty, self, nameOf, options, onChange }: {
  hits: ReturnType<typeof searchLines>;
  empty: boolean;
  self?: string;
  nameOf?: NameOf;
  options: CatalogOptions;
  onChange: (next: CatalogOptions) => void;
}) {
  const results = useRef<HTMLDivElement>(null);
  const [limit, setLimit] = useState(batchSize);
  const { scope, query, order } = options;
  const author = typeof scope === "object" && "author" in scope ? scope.author : undefined;
  const length = typeof scope === "object" && "length" in scope ? scope.length : undefined;
  const custom = length ? t("stats.length", { count: length }) : author && author !== self && nameOf?.(author);
  const reset = () => onChange({ ...options, scope: "all", query: "" });
  const filter = (next: Scope) => {
    if (next === scope || (typeof next === "object" && "author" in next && next.author === author)) return;
    haptic("tick");
    onChange({ ...options, scope: next });
  };
  useLayoutEffect(() => {
    results.current!.scrollTop = 0;
    setLimit(batchSize);
  }, [options]);
  return (
    <section class="stats-catalog">
      <div class="stats-title"><h3>{labels.catalog}</h3>{labels.locateHint}</div>
      <div class="stats-search">
        <Icon name="search" size="sm" />
        <input class="input" aria-label={labels.search} placeholder={labels.placeholder} autocomplete="off"
          value={query} onInput={event => onChange({ ...options, query: event.currentTarget.value })}
          onKeyDown={event => {
            if (event.key === "Enter" && !event.isComposing) event.currentTarget.blur();
          }} />
        {query && <button class="icon-btn" aria-label={labels.clear} onPointerDown={event => event.preventDefault()}
          onClick={() => onChange({ ...options, query: "" })}><Icon name="close" size="sm" /></button>}
      </div>
      <div class="stats-filters">
        <button class="btn small" aria-pressed={scope === "all"} onClick={() => filter("all")}>{labels.all}</button>
        {nameOf && self && <button class="btn small" aria-pressed={author === self} onClick={() => filter({ author: self })}>{labels.mine}</button>}
        <button class="btn small" aria-pressed={scope === "repeated"} onClick={() => filter("repeated")}>{labels.repeated}</button>
        <select class="input" aria-label={labels.sort} value={order}
          onChange={event => onChange({ ...options, order: event.currentTarget.value as Order })}>
          <option value="latest">{labels.latest}</option>
          <option value="first">{labels.first}</option>
          <option value="links">{labels.linksOrder}</option>
          <option value="longest">{labels.longest}</option>
        </select>
        {custom && <button class="btn small row-enter" aria-pressed="true" onClick={() => filter("all")}>
          {custom}<Icon name="close" size="xs" />
        </button>}
      </div>
      <div class="stats-meta" aria-live="polite">
        {t("stats.results", { unique: hits.groups.length, count: hits.count })}
        {(query || scope !== "all") && <button class="btn-text" onClick={reset}>{labels.reset}</button>}
      </div>
      <div class="stats-results" ref={results}>
        <div class="stats-list" key={order}>
          {hits.groups.slice(0, limit).map((items, index) => (
            <LineRow key={items[0].line.text} group={items} search={hits.search} nameOf={nameOf} position={index} />
          ))}
        </div>
        {limit < hits.groups.length &&
          <button class="btn small block" onClick={() => setLimit(limit + batchSize)}>{labels.more}</button>}
        {!hits.count && (
          <div class="stats-empty row-enter">
            <b>{empty ? labels.empty : labels.noResults}</b>
            <p>{empty ? labels.emptyCatalog : labels.retry}</p>
            {!empty && <button class="btn small" onClick={reset}>{labels.allLines}</button>}
          </div>
        )}
      </div>
    </section>
  );
}
