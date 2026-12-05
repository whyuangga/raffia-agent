/**
 * Pinned sessions: they sit at the top of their own workspace, above (and outside) the time groups.
 * The list order is kept inside both parts, so pinned sessions follow the chosen sort too.
 */
export function isPinned(c: { pinnedAt?: number | null }): boolean {
  return typeof c.pinnedAt === "number" && c.pinnedAt > 0;
}

export function splitPinned<T extends { pinnedAt?: number | null }>(items: T[]): { pinned: T[]; rest: T[] } {
  const pinned: T[] = [];
  const rest: T[] = [];
  for (const it of items) (isPinned(it) ? pinned : rest).push(it);
  return { pinned, rest };
}
