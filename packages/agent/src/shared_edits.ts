/**
 * "Another chat changed this file too": when two chats work in the same folder, one can overwrite what the other
 * just did. Raffia remembers which chat changed which file (edit tools) for a while; when a reply changes a file
 * another chat changed within that time, the reply gets a warning with a link to that chat.
 * Only changes made with Raffia's edit tools are seen (not files a shell command changed).
 */
import path from "node:path";
import type { FileDiff, SharedFileWarning } from "@raffia/shared";

/** How long a change counts as "recent" */
export const SHARED_EDIT_WINDOW_MS = 30 * 60_000;
/** Most files remembered (oldest are forgotten first) */
const MAX_FILES = 2_000;

/** Same file on Windows regardless of letter case */
function keyOf(abs: string): string {
  const p = path.resolve(abs);
  return process.platform === "win32" ? p.toLowerCase() : p;
}

export class SharedEdits {
  private last = new Map<string, { convId: string; at: number }>();

  constructor(
    private titleOf: (convId: string) => string,
    private now: () => number = Date.now
  ) {}

  /**
   * Chat `convId` changed these files. Returns the files another chat changed within the window (once per file
   * and other chat: after the warning this chat counts as the latest one to change it).
   */
  note(convId: string, workDir: string, diffs: FileDiff[]): SharedFileWarning[] {
    const now = this.now();
    const out: SharedFileWarning[] = [];
    for (const d of diffs) {
      const abs = d.kind === "move" ? d.newAbsPath : d.absPath;
      const all = d.kind === "move" && d.absPath ? [d.absPath, abs] : [abs];
      for (const a of all) {
        if (!a) continue;
        const key = keyOf(a);
        const prev = this.last.get(key);
        if (prev && prev.convId !== convId && now - prev.at < SHARED_EDIT_WINDOW_MS) {
          const rel = path.relative(workDir, a);
          const shown = rel && !rel.startsWith("..") && !path.isAbsolute(rel) ? rel.split(path.sep).join("/") : a;
          if (!out.some((x) => x.path === shown)) out.push({ path: shown, conversationId: prev.convId, title: this.titleOf(prev.convId), at: prev.at });
        }
        this.last.delete(key);
        this.last.set(key, { convId, at: now });
      }
    }
    this.prune(now);
    return out;
  }

  private prune(now: number): void {
    for (const [k, v] of this.last) {
      if (now - v.at >= SHARED_EDIT_WINDOW_MS || this.last.size > MAX_FILES) this.last.delete(k);
      else break;
    }
  }
}
