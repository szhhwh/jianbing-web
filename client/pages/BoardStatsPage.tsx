import { useLayoutEffect, useMemo, useRef, useState } from "preact/hooks";
import { t, zhCN } from "../../shared/i18n";
import { cellKey, cellsOf, charsOf } from "../../shared/rules";
import { playerColor } from "../board/appearance";
import type { Board } from "../board/Board";
import { boardStats, searchLines, type BoardStats, type Placement, type Scope } from "../room/board-stats";
import { ORIENT_LABEL } from "../room/OrientSeg";
import type { RoomStore } from "../room/store";
import { openPanel, replacePanel, useRoute } from "../router";
import { Icon } from "../ui/Icon";
import { haptic, stagger } from "../ui/motion";
import { Tabs } from "../ui/Tabs";
import { afterMotion, usePanel } from "../ui/usePanel";
import { StatsCatalog, type CatalogOptions, type NameOf } from "./StatsCatalog";
import "./board-stats.css";

const labels = zhCN.stats;
type BoardRef = { current: Board | null };
type Page = "overview" | "lines";
type ShowLines = (scope: Scope, query?: string) => void;

function Contributions({ stats, self, nameOf, show }: {
  stats: BoardStats; self?: string; nameOf?: NameOf; show: ShowLines;
}) {
  const figures = nameOf
    ? stats.authors.map(([author, amount]) => ({
        label: nameOf(author), amount, scope: { author }, color: author === self ? undefined : playerColor(author),
      }))
    : stats.lengths.map(([length, amount]) => ({
        label: t("stats.length", { count: length }), amount, scope: { length }, color: undefined,
      }));
  return (
    <section class="card-enter" style={stagger(3, "card")}>
      <div class="stats-title">
        <h3>{nameOf ? labels.writersTitle : labels.lengths}</h3>
        <button class="btn-text" onClick={() => show("all")}>{labels.allLines}<Icon name="chevronRight" size="xs" /></button>
      </div>
      {figures.map(({ label, amount, scope, color }, index) => (
        <button class="stats-person pressable" key={"author" in scope ? scope.author : scope.length}
          style={{ "--player": color }} onClick={() => show(scope)}>
          <span class="seal" aria-hidden="true">{"length" in scope ? scope.length : charsOf(label)[0]}</span>
          <span class="stats-name" title={label}>{label}</span>
          <span class="stats-track">
            <i style={{ ...stagger(index), transform: `scaleX(${amount / figures[0].amount})` }} />
          </span>
          {t("common.lineCount", { count: amount })}<Icon name="chevronRight" size="xs" />
        </button>
      ))}
    </section>
  );
}

function Overview({ stats, store, self, nameOf, show, close }: {
  stats: BoardStats; store: RoomStore; self?: string; nameOf?: NameOf; show: ShowLines; close: () => void;
}) {
  const { best, count, authors } = stats;
  return (
    <section class="stats-overview">
      <div class="card stats-hero">
        <div class="stats-scene">
          <span>{nameOf && count ? t("stats.writers", { count: authors.length }) : labels.local}</span>
          <div><b class="bump" key={count}>{count}</b>{labels.unit}</div>
          <span class="stats-unique">{t("stats.unique", { count: stats.groups.size })}</span>
        </div>
        <div class="stats-numbers">
          {(["characters", "occupied", "shared"] as const).map(metric => (
            <div key={metric}><b class="bump" key={stats[metric]}>{stats[metric]}</b>{labels[metric]}</div>
          ))}
        </div>
      </div>
      {!count ? (
        <div class="stats-empty card-enter">
          <div class="seal">{zhCN.app.fallbackSealChar}</div>
          <b>{labels.empty}</b><p>{labels.emptyHint}</p>
          <button class="btn primary" onClick={close}>{labels.back}</button>
        </div>
      ) : (
        <>
          <div class="stats-title"><h3>{labels.mostLinked}</h3></div>
          {best ? (
            <button class="room-card stats-feature" style={stagger(1, "card")} onClick={() => {
              haptic("light");
              openPanel({ kind: "board-locate", lineId: best.line.id, fromCatalog: false });
            }}>
              <span class="meta">
                <span class="stats-verse">
                  {cellsOf(best.line).map(cell => {
                    const key = cellKey(cell.x, cell.y);
                    return <span key={key} class={store.grid.get(key)!.ids.length > 1 ? "joint" : ""}>{cell.ch}</span>;
                  })}
                </span>
                <span class="sub">
                  <strong>{t("stats.links", { count: best.links })}</strong>
                  {nameOf && ` · ${t("stats.writtenBy", { name: nameOf(best.line.authorId) })}`}
                </span>
              </span>
              <Icon name="pin" size="sm" />
            </button>
          ) : <div class="room-card hint">{labels.noLinks}</div>}
          <section class="card-enter" style={stagger(2, "card")}>
            <div class="stats-title"><h3>{labels.frequent}</h3>{labels.pickChar}</div>
            <div class="stats-letters">
              {stats.frequent.map(([char, amount]) => (
                <button class="pressable" key={char} onClick={() => show("all", char)}>
                  <span class="seal">{char}</span>{t("stats.times", { count: amount })}
                </button>
              ))}
            </div>
          </section>
          <Contributions stats={stats} self={self} nameOf={nameOf} show={show} />
        </>
      )}
    </section>
  );
}

function Locator({ boardRef, lineId, group, nameOf }: { boardRef: BoardRef; lineId: string; group: Placement[]; nameOf?: NameOf }) {
  const { panel, closePanel, closePanelsFrom } = useRoute();
  const area = useRef<HTMLDivElement>(null);
  const keepLocation = useRef(false);
  const active = panel?.kind === "board-locate";
  const index = group.findIndex(item => item.line.id === lineId);
  const line = group[index]?.line;
  useLayoutEffect(() => () => boardRef.current?.clearLocation(keepLocation.current ? "keep" : "restore"), [boardRef]);
  useLayoutEffect(() => {
    if (!active) return;
    if (!line) {
      closePanel();
      return;
    }
    const space = area.current!;
    const locate = () => boardRef.current?.locateLine(line, space.getBoundingClientRect());
    locate();
    const observer = new ResizeObserver(locate);
    observer.observe(space);
    return () => observer.disconnect();
  }, [line, boardRef, active]);
  if (!line) return null;
  return (
    <div class="panel stats-location" inert={!active}>
      <button class="icon-btn" aria-label={labels.return} onClick={closePanel}><Icon name="back" /></button>
      <div class="stats-space" ref={area} />
      <div class="card bar-enter stats-locator">
        <div class="stats-locator-info" aria-live="polite">
          <span class="poem-text">{line.text}</span>
          <div class="hint row-enter" key={line.id}>
            {nameOf && `${nameOf(line.authorId)} · `}{ORIENT_LABEL[line.o]}
            {group.length > 1 && <span class="stats-place"> · {t("stats.place", { index: index + 1, count: group.length })}</span>}
          </div>
        </div>
        {group.length > 1 && (
          <button class="btn-text stats-next" onClick={() => {
            if (!active) return;
            haptic("tick");
            replacePanel({ ...panel, lineId: group[(index + 1) % group.length].line.id });
          }}>{labels.next}<Icon name="chevronRight" size="xs" /></button>
        )}
        <div class="stats-locator-actions">
          <button class="btn stats-return-stats" onClick={closePanel}>
            <Icon name="chart" size="sm" />{labels.return}
          </button>
          <button class="btn primary" onClick={() => {
            haptic("light");
            keepLocation.current = true;
            closePanelsFrom("board-stats");
          }}>
            <Icon name="pin" size="sm" />{labels.back}
          </button>
        </div>
      </div>
    </div>
  );
}

export function BoardStatsPage({ store, session, boardRef }: { store: RoomStore; session: RoomStore; boardRef: BoardRef }) {
  const { panel, closePanel } = useRoute();
  const { container, closing, close } = usePanel(closePanel);
  const [page, setPage] = useState<Page>("overview");
  const [options, setOptions] = useState<CatalogOptions>({ scope: "all", query: "", order: "latest" });
  const stats = useMemo(() => boardStats(store), [store.lines, store.seq]);
  const hits = useMemo(() => searchLines(stats, options.query, options.scope, options.order), [stats, options]);
  const self = session.me?.userId;
  const nameOf = store.guest ? undefined : (author: string) => author === self ? labels.me : session.memberName(author);
  const active = panel?.kind === "board-locate" ? panel : null;
  const [retained, setRetained] = useState(active);
  useLayoutEffect(() => {
    if (active) setRetained(active);
    else if (retained) return afterMotion(container.current!, () => setRetained(null));
  }, [active, retained]);
  const located = active ?? retained;
  const line = located && store.lines.get(located.lineId);
  const matching = line && located.fromCatalog && hits.groups.find(items => items[0].line.text === line.text);
  const show: ShowLines = (scope, query = "") => {
    haptic("tick");
    setOptions({ ...options, scope, query });
    setPage("lines");
  };
  return (
    <>
      {located && <Locator boardRef={boardRef} lineId={located.lineId}
        group={matching || (line && stats.groups.get(line.text)) || []} nameOf={nameOf} />}
      <div ref={container} class={`panel stats-page${closing ? " closing" : ""}`} data-locating={active ? "" : undefined}
        inert={closing || !!located}>
        <div class="stats-content page-enter">
          <header>
            <button class="icon-btn" aria-label={t("common.back")} onClick={close}><Icon name="back" /></button>
            <h2>{labels.title}</h2>
          </header>
          <Tabs<Page> class="tabs-leading" active={page} label={labels.title} onPick={setPage} items={[
            { key: "overview", label: labels.overview },
            { key: "lines", label: <>{labels.lines} <small>{stats.groups.size}</small></> },
          ]} />
          <div class="stats-columns" data-page={page}>
            <Overview stats={stats} store={store} self={self} nameOf={nameOf} show={show} close={close} />
            <StatsCatalog hits={hits} empty={!stats.count} self={self} nameOf={nameOf} options={options} onChange={setOptions} />
          </div>
        </div>
      </div>
    </>
  );
}
