import type { Line } from "../../shared/protocol";
import { cellKey, cellsOf, stripPoemText, type Grid } from "../../shared/rules";

export type Placement = { line: Line; length: number; links: number };
export type Scope = "all" | "repeated" | { author: string } | { length: number };
export type Order = "latest" | "first" | "links" | "longest";
export type BoardStats = ReturnType<typeof boardStats>;

function increment<Key>(counts: Map<Key, number>, key: Key) {
  counts.set(key, (counts.get(key) ?? 0) + 1);
}

function byCount<Key>(counts: Map<Key, number>) {
  return [...counts].sort((left, right) => right[1] - left[1]);
}

export function boardStats({ lines, grid }: { lines: ReadonlyMap<string, Line>; grid: Grid }) {
  const groups = new Map<string, Placement[]>();
  const letters = new Map<string, number>();
  const lengths = new Map<number, number>();
  const authors = new Map<string, number>();
  let characters = 0;
  let shared = 0;
  let best: Placement | undefined;
  for (const cell of grid.values()) {
    if (cell.ids.length > 1) shared++;
  }
  for (const line of lines.values()) {
    const cells = cellsOf(line);
    characters += cells.length;
    increment(lengths, cells.length);
    increment(authors, line.authorId);
    const neighbors = new Set<string>();
    for (const cell of cells) {
      increment(letters, cell.ch);
      for (const id of grid.get(cellKey(cell.x, cell.y))!.ids) {
        if (id !== line.id) neighbors.add(id);
      }
    }
    const item = { line, length: cells.length, links: neighbors.size };
    if (item.links > (best?.links ?? 0)) best = item;
    const group = groups.get(line.text);
    if (group) group.push(item);
    else groups.set(line.text, [item]);
  }
  return {
    count: lines.size, characters, occupied: grid.size, shared, groups, best,
    frequent: byCount(letters).slice(0, 5), authors: byCount(authors), lengths: byCount(lengths),
  };
}

export function searchLines(stats: BoardStats, query: string, scope: Scope, order: Order) {
  const search = stripPoemText(query);
  const rank = (item: Placement) => {
    switch (order) {
      case "links": return item.links;
      case "longest": return item.length;
      case "first": return -item.line.createdAt;
      case "latest": return item.line.createdAt;
    }
  };
  const compare = (left: Placement, right: Placement) =>
    rank(right) - rank(left) || right.line.createdAt - left.line.createdAt;
  const groups: Placement[][] = [];
  let count = 0;
  for (const [text, group] of stats.groups) {
    if (!text.includes(search) || (scope === "repeated" && group.length === 1)) continue;
    const matches = typeof scope === "string" ? group : group.filter(item =>
      "author" in scope ? item.line.authorId === scope.author : item.length === scope.length);
    if (!matches.length) continue;
    groups.push(matches.length === 1 ? matches : [...matches].sort(compare));
    count += matches.length;
  }
  groups.sort((left, right) => compare(left[0], right[0]));
  return { search, count, groups };
}
