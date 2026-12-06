import type { PoemSuggestion } from "../../shared/protocol";
import { t } from "../../shared/i18n";
import poemUrl from "../../data/poems.json?url&no-inline";

type Poem = [title: string, author: string, dynasty: string, collection: string, lines: string[]];
let corpus: Promise<{ poems: Poem[] }> | undefined;

export async function suggestGuestPoems(q: string, must: string): Promise<PoemSuggestion[]> {
  corpus ??= fetch(poemUrl, { credentials: "omit" })
    .then((response) => {
      if (!response.ok) throw new Error(t("board.guestPoemsLoadError"));
      return response.json() as Promise<{ poems: Poem[] }>;
    })
    .catch((error) => {
      corpus = undefined;
      throw error;
    });
  const { poems } = await corpus;
  const chars = [...new Set(q)];
  const matches = new Map<string, { item: PoemSuggestion; score: number }>();
  for (const [title, author, dynasty, , lines] of poems) {
    for (const text of lines) {
      if (matches.has(text) || (must && !text.includes(must))) continue;
      let score = 0;
      if (q && text === q) score = 3;
      else if (q && text.startsWith(q)) score = 2;
      else if (q && text.includes(q)) score = 1;
      else if (!chars.every((ch) => text.includes(ch))) continue;
      matches.set(text, { item: { text, title, author, dynasty }, score });
      if (!q && matches.size === 20) return [...matches.values()].map(({ item }) => item);
    }
  }
  return [...matches.values()].sort((a, b) => b.score - a.score).slice(0, 20).map(({ item }) => item);
}
