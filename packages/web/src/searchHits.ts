import type { ChatSearchHit } from "@raffia/shared";

/** Words of the query (a phrase in quotes stays together) */
export function hitWords(q: string): string[] {
  const out: string[] = [];
  const re = /"([^"]+)"|(\S+)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(q))) out.push((m[1] ?? m[2]).trim());
  return out.filter(Boolean);
}

/** The snippet split into plain and matched pieces */
export function markPieces(text: string, words: string[]): { text: string; hit: boolean }[] {
  const ws = words.filter((w) => w.length > 0).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"));
  if (!ws.length) return [{ text, hit: false }];
  const re = new RegExp(`(${ws.join("|")})`, "gi");
  return text
    .split(re)
    .filter((p) => p !== "")
    .map((p) => ({ text: p, hit: ws.some((w) => new RegExp(`^${w}$`, "i").test(p)) }));
}

/** One row per session: its newest matching message, and how many more matched */
export function groupHits(hits: ChatSearchHit[]): { hit: ChatSearchHit; more: number }[] {
  const seen = new Map<string, { hit: ChatSearchHit; more: number }>();
  for (const h of hits) {
    const cur = seen.get(h.conversationId);
    if (cur) cur.more += 1;
    else seen.set(h.conversationId, { hit: h, more: 0 });
  }
  return [...seen.values()];
}
