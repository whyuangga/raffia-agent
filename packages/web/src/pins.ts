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

/**
 * Workspace order: pinned ones on top (first pinned first, so the order stays put), then the Default workspace,
 * then the rest in their usual order.
 */
export function orderWorkspaces<T extends { pinnedAt?: number | null }>(defaultWs: T, folders: T[]): T[] {
  const { pinned, rest } = splitPinned(folders);
  pinned.sort((a, b) => (a.pinnedAt as number) - (b.pinnedAt as number));
  return [...pinned, defaultWs, ...rest];
}
