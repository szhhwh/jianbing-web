import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { t, zhCN } from "../../shared/i18n";
import { cellKey, cellsOf, charsOf } from "../../shared/rules";
import type { Board } from "../board/Board";
import { boardStats, searchLines, type BoardStats, type Order, type Placement, type Scope } from "../room/board-stats";
import { ORIENT_LABEL } from "../room/OrientSeg";
import type { RoomStore } from "../room/store";
import { trackViewportOcclusion } from "../room/viewport";
import { openPanel, replacePanel, useRoute } from "../router";
import { Icon } from "../ui/Icon";
import { Tabs } from "../ui/Tabs";
import "./board-stats.css";

const labels = zhCN.stats;
const batchSize = 60;
type BoardRef = { current: Board | null };
type NameOf = (author: string) => string;
type Page = "overview" | "lines";

function Overview({ stats, store, nameOf, show }: {
  stats: BoardStats;
  store: RoomStore;
  nameOf: NameOf;
  show: (scope: Scope, query?: string) => void;
}) {
  const { closePanel } = useRoute();
  const { best, count, authors, lengths } = stats;
  const figures = store.guest
    ? lengths.map(([length, amount]) => ({ label: t("stats.length", { count: length }), amount, scope: { length } }))
    : authors.map(([author, amount]) => ({ label: nameOf(author), amount, scope: { author } }));
  return (
    <section class="stats-overview">
      <div class="stats-hero">
        <div class="stats-scene">
          <span>{store.guest || !count ? labels.local : t("stats.writers", { count: authors.length })}</span>
          <div><b>{count}</b>{labels.unit}</div>
          <button onClick={() => show("all")}>
            {t("stats.unique", { count: stats.groups.size })}<Icon name="chevronRight" size="xs" />
          </button>
        </div>
        <div class="stats-numbers">
          <div><b>{stats.characters}</b>{labels.characters}</div>
          <div><b>{stats.occupied}</b>{labels.occupied}</div>
          <div><b>{stats.shared}</b>{labels.shared}</div>
        </div>
      </div>
      {!count ? (
        <div class="stats-empty">
          <div class="stats-tile">{zhCN.app.fallbackSealChar}</div>
          <b>{labels.empty}</b><p>{labels.emptyHint}</p>
          <button class="btn primary" onClick={closePanel}>{labels.back}</button>
        </div>
      ) : (
        <>
          <div class="stats-title"><h3>{labels.mostLinked}</h3>{best && labels.locate}</div>
          {best ? (
            <button class="stats-feature" onClick={() => openPanel({ kind: "board-locate", lineId: best.line.id, fromCatalog: false })}>
              <div>
                <div class="stats-verse">
                  {cellsOf(best.line).map(cell => {
                    const key = cellKey(cell.x, cell.y);
                    return <span key={key} class={store.grid.get(key)!.ids.length > 1 ? "joint" : ""}>{cell.ch}</span>;
                  })}
                </div>
                <small>
                  <strong>{t("stats.links", { count: best.links })}</strong>
                  {!store.guest && ` · ${t("stats.writtenBy", { name: nameOf(best.line.authorId) })}`}
                </small>
              </div>
              <span><Icon name="pin" size="sm" /></span>
            </button>
          ) : <div class="stats-feature">{labels.noLinks}</div>}
          <div class="stats-title"><h3>{labels.frequent}</h3>{labels.pickChar}</div>
          <div class="stats-letters">
            {stats.frequent.map(([char, amount]) => (
              <button key={char} onClick={() => show("all", char)}>
                <span class="stats-tile">{char}</span>{t("stats.times", { count: amount })}
              </button>
            ))}
          </div>
          <div class="stats-title">
            <h3>{store.guest ? labels.lengths : labels.writersTitle}</h3>
            <button onClick={() => show("all")}>{labels.allLines}<Icon name="chevronRight" size="xs" /></button>
          </div>
          {figures.map(({ label, amount, scope }) => (
            <button class="stats-person" key={"author" in scope ? scope.author : scope.length} onClick={() => show(scope)}>
              <span aria-hidden="true">{"length" in scope ? scope.length : charsOf(label)[0]}</span>
              <span title={label}>{label}</span>
              <span><i style={{ width: `${amount / figures[0].amount * 100}%` }} /></span>
              {t("common.lineCount", { count: amount })}<Icon name="chevronRight" size="xs" />
            </button>
          ))}
        </>
      )}
    </section>
  );
}

function LineRow({ group, search, nameOf }: { group: Placement[]; search: string; nameOf?: NameOf }) {
  const { line, links } = group[0];
  const authors = nameOf && [...new Set(group.map(item => item.line.authorId))].map(nameOf).join("、");
  return (
    <button class="stats-line" onClick={() => openPanel({ kind: "board-locate", lineId: line.id, fromCatalog: true })}>
      <div>
        <div>
          {search ? line.text.split(search).map((part, index) => <>{index > 0 && <mark>{search}</mark>}{part}</>) : line.text}
          {group.length > 1 && <span>×{group.length}</span>}
        </div>
        <small>
          {authors && `${authors} · `}
          {group.length > 1 ? t("stats.places", { count: group.length }) : `${ORIENT_LABEL[line.o]} · ${t("stats.links", { count: links })}`}
        </small>
      </div>
      <Icon name="pin" size="sm" />
    </button>
  );
}

function Locator({ boardRef, group, index, nameOf }: {
  boardRef: BoardRef; group: Placement[]; index: number; nameOf?: NameOf;
}) {
  const { panel, closePanel } = useRoute();
  const area = useRef<HTMLDivElement>(null);
  const line = group[index]?.line;
  useLayoutEffect(() => {
    if (!line) {
      closePanel();
      return;
    }
    const space = area.current!;
    const observer = new ResizeObserver(() => boardRef.current?.locateLine(line, space.getBoundingClientRect()));
    observer.observe(space);
    return () => {
      observer.disconnect();
      if (boardRef.current?.locatedId === line.id) boardRef.current.clearLocation();
    };
  }, [line, boardRef]);
  if (!line || panel?.kind !== "board-locate") return null;
  return (
    <div class="stats-location">
      <button class="icon-btn" aria-label={labels.return} onClick={closePanel}><Icon name="back" /></button>
      <div class="stats-space" ref={area} />
      <div class="stats-locator">
        <div aria-live="polite">
          <b>{line.text}</b>
          <small>
            {nameOf && `${nameOf(line.authorId)} · `}{ORIENT_LABEL[line.o]}
            {group.length > 1 && ` · ${t("stats.place", { index: index + 1, count: group.length })}`}
          </small>
        </div>
        {group.length > 1 && (
          <button onClick={() => replacePanel({ ...panel, lineId: group[(index + 1) % group.length].line.id })}>
            {labels.next}
          </button>
        )}
        <button onClick={closePanel}>{labels.return}</button>
      </div>
    </div>
  );
}

export function BoardStatsPage({ store, session, boardRef }: { store: RoomStore; session: RoomStore; boardRef: BoardRef }) {
  const { panel, closePanel } = useRoute();
  const container = useRef<HTMLDivElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const [page, setPage] = useState<Page>("overview");
  const [scope, setScope] = useState<Scope>("all");
  const [query, setQuery] = useState("");
  const [order, setOrder] = useState<Order>("latest");
  const [limit, setLimit] = useState(batchSize);
  const stats = useMemo(() => boardStats(store), [store.lines, store.seq]);
  const hits = useMemo(() => searchLines(stats, query, scope, order), [stats, query, scope, order]);
  const self = session.me?.userId;
  const nameOf = (author: string) => author === self ? labels.me : session.memberName(author);
  const names = store.guest ? undefined : nameOf;
  const located = panel?.kind === "board-locate" ? panel : null;
  const line = located && store.lines.get(located.lineId);
  const matching = line && located.fromCatalog && hits.groups.find(items => items[0].line.text === line.text);
  const group = matching || (line && stats.groups.get(line.text)) || [];
  const author = typeof scope === "object" && "author" in scope ? scope.author : undefined;
  const show = (filter: Scope, text = "") => {
    setQuery(text);
    setScope(filter);
    setPage("lines");
    results.current!.scrollTop = 0;
  };
  useEffect(() => trackViewportOcclusion(container.current!, container.current!), []);
  useLayoutEffect(() => {
    results.current!.scrollTop = 0;
    setLimit(batchSize);
  }, [scope, query, order]);
  return (
    <>
      <div ref={container} class="stats-page" inert={!!located}>
        <div class="stats-content">
          <header><button onClick={closePanel}><Icon name="back" />{labels.title}</button></header>
          <Tabs<Page> active={page} label={labels.title} onPick={setPage} items={[
            { key: "overview", label: labels.overview },
            { key: "lines", label: <>{labels.lines}<small>{stats.groups.size}</small></> },
          ]} />
          <div class="stats-columns" data-page={page}>
            <Overview stats={stats} store={store} nameOf={nameOf} show={show} />
            <section class="stats-catalog">
              <div class="stats-title"><h3>{labels.catalog}</h3>{labels.locateHint}</div>
              <div class="stats-search">
                <Icon name="search" size="sm" />
                <input aria-label={labels.search} placeholder={labels.placeholder} autocomplete="off"
                  value={query} onInput={event => setQuery(event.currentTarget.value)}
                  onKeyDown={event => {
                    if (event.key === "Enter" && !event.isComposing) event.currentTarget.blur();
                  }} />
                {query && <button aria-label={labels.clear} onClick={() => setQuery("")}><Icon name="close" size="sm" /></button>}
              </div>
              <div class="stats-filters">
                <button aria-pressed={scope === "all"} onClick={() => setScope("all")}>{labels.all}</button>
                {names && self && <button aria-pressed={author === self} onClick={() => setScope({ author: self })}>{labels.mine}</button>}
                <button aria-pressed={scope === "repeated"} onClick={() => setScope("repeated")}>{labels.repeated}</button>
                {author && author !== self && <button aria-pressed="true" onClick={() => setScope("all")}>{nameOf(author)} ×</button>}
                {typeof scope === "object" && "length" in scope &&
                  <button aria-pressed="true" onClick={() => setScope("all")}>{t("stats.length", { count: scope.length })} ×</button>}
                <select aria-label={labels.sort} value={order} onChange={event => setOrder(event.currentTarget.value as Order)}>
                  <option value="latest">{labels.latest}</option>
                  <option value="first">{labels.first}</option>
                  <option value="links">{labels.linksOrder}</option>
                  <option value="longest">{labels.longest}</option>
                </select>
              </div>
              <div class="stats-meta" aria-live="polite">
                {t("stats.results", { unique: hits.groups.length, count: hits.count })}
                {(query || scope !== "all") && <button onClick={() => show("all")}>{labels.reset}</button>}
              </div>
              <div class="stats-results" ref={results}>
                {hits.groups.slice(0, limit).map(items => (
                  <LineRow key={items[0].line.text} group={items} search={hits.search} nameOf={names} />
                ))}
                {limit < hits.groups.length &&
                  <button class="stats-more" onClick={() => setLimit(limit + batchSize)}>{labels.more}</button>}
                {!hits.count && (
                  <div class="stats-empty">
                    <b>{stats.count ? labels.noResults : labels.empty}</b>
                    <p>{stats.count ? labels.retry : labels.emptyCatalog}</p>
                    {!!stats.count && <button onClick={() => show("all")}>{labels.allLines}</button>}
                  </div>
                )}
              </div>
            </section>
          </div>
        </div>
      </div>
      {located && <Locator boardRef={boardRef} group={group} index={group.findIndex(item => item.line.id === located.lineId)} nameOf={names} />}
    </>
  );
}
