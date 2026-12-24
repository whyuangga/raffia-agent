import { readFile } from "node:fs/promises";
import path from "node:path";
import type { PluginPanelInfo, UiLang } from "@raffia/shared";
import { pick } from "./i18n.js";

/**
 * #22 Plugin bisa menambah panel sendiri (Custom UI panels registered by plugins).
 *
 * Plugins register panels either:
 * 1) Programmatically in Cordis via `ctx.panels.register({ id, title, html | render, onAction })`
 * 2) Declaratively in `package.json` under `raffia.panels` / `dsh.panels`: `[{ id, title, description, file }]`
 *
 * Rendered inside a sandboxed `<iframe sandbox="allow-scripts allow-forms">` in RightPanel so plugin UI code
 * runs in an opaque origin and can never read Raffia's auth token or localStorage. Interactive actions talk to
 * `POST /api/plugins/panels/:id/action` through a parent `postMessage` bridge.
 */

export interface PluginPanelContext {
  workspaceDir: string;
  conversationId?: string;
  lang: UiLang;
}

export interface PluginPanelRegistration {
  id: string;
  pluginName: string;
  title: string;
  description?: string;
  icon?: string;
  html?: string;
  /** Relative HTML file inside the plugin's package directory */
  filePath?: string;
  render?: (ctx: PluginPanelContext) => Promise<string> | string;
  onAction?: (
    action: string,
    payload: Record<string, unknown>,
    ctx: PluginPanelContext
  ) => Promise<unknown> | unknown;
}

const BRIDGE_SCRIPT = `<script>
window.raffiaPanel = {
  sendAction(action, payload) {
    const reqId = Math.random().toString(36).slice(2);
    window.parent.postMessage({ __raffiaPanel: true, reqId, action: String(action || ""), payload: payload || {} }, "*");
    return new Promise((resolve, reject) => {
      function onMsg(ev) {
        const d = ev.data;
        if (!d || !d.__raffiaPanelReply || d.reqId !== reqId) return;
        window.removeEventListener("message", onMsg);
        if (d.error) reject(new Error(d.error));
        else resolve(d.result);
      }
      window.addEventListener("message", onMsg);
    });
  }
};
</script>`;

function injectBridge(html: string): string {
  if (html.includes("window.raffiaPanel")) return html;
  if (/<\/head>/i.test(html)) return html.replace(/<\/head>/i, `${BRIDGE_SCRIPT}</head>`);
  if (/<body[^>]*>/i.test(html)) return html.replace(/<body[^>]*>/i, (m) => `${m}${BRIDGE_SCRIPT}`);
  return `<!doctype html><html><head><meta charset="utf-8">${BRIDGE_SCRIPT}</head><body>${html}</body></html>`;
}

class PluginPanelRegistry {
  private panels = new Map<string, PluginPanelRegistration>();

  register(def: PluginPanelRegistration): () => void {
    const rawId = String(def.id ?? "").trim().replace(/[^a-zA-Z0-9._:-]/g, "-");
    if (!rawId) throw new Error("Panel id is required");
    const fullId = rawId.includes(":") ? rawId : `${def.pluginName}:${rawId}`;
    const entry: PluginPanelRegistration = {
      ...def,
      id: fullId,
      title: String(def.title || rawId).slice(0, 60),
      description: def.description ? String(def.description).slice(0, 240) : undefined,
    };
    this.panels.set(fullId, entry);
    return () => {
      if (this.panels.get(fullId) === entry) this.panels.delete(fullId);
    };
  }

  list(): PluginPanelInfo[] {
    return Array.from(this.panels.values()).map((p) => ({
      id: p.id,
      pluginName: p.pluginName,
      title: p.title,
      ...(p.description ? { description: p.description } : {}),
      ...(p.icon ? { icon: p.icon } : {}),
    }));
  }

  has(id: string): boolean {
    return this.panels.has(id);
  }

  async render(id: string, ctx: PluginPanelContext): Promise<string> {
    const p = this.panels.get(id);
    if (!p) {
      throw new Error(pick(ctx.lang, `Panel plugin "${id}" tidak ditemukan.`, `Plugin panel "${id}" not found.`));
    }
    let raw = "";
    if (typeof p.render === "function") {
      const rendered = await p.render(ctx);
      if (typeof rendered === "string") {
        raw = rendered;
      } else if (rendered && typeof rendered === "object" && typeof (rendered as { html?: unknown }).html === "string") {
        raw = (rendered as { html: string }).html;
      } else {
        raw = String(rendered ?? "");
      }
    } else if (p.filePath) {
      raw = await readFile(p.filePath, "utf8");
    } else {
      raw = p.html ?? "";
    }
    return injectBridge(raw);
  }

  async dispatchAction(
    id: string,
    action: string,
    payload: Record<string, unknown>,
    ctx: PluginPanelContext
  ): Promise<unknown> {
    const p = this.panels.get(id);
    if (!p) {
      throw new Error(pick(ctx.lang, `Panel plugin "${id}" tidak ditemukan.`, `Plugin panel "${id}" not found.`));
    }
    if (typeof p.onAction !== "function") {
      return { ok: false, message: pick(ctx.lang, "Panel ini tidak menerima aksi.", "This panel does not handle actions.") };
    }
    return await p.onAction(action, payload, ctx);
  }

  clear(): void {
    this.panels.clear();
  }
}

export const pluginPanels = new PluginPanelRegistry();

/** Extract declarative panel manifests from package.json (`raffia.panels` or `dsh.panels`). */
export function declarativePanelsFromPackageJson(
  pkgName: string,
  pkgDir: string,
  rawPkg: Record<string, unknown>
): PluginPanelRegistration[] {
  const raffiaField = rawPkg.raffia as Record<string, unknown> | undefined;
  const dshField = rawPkg.dsh as Record<string, unknown> | undefined;
  const arr = Array.isArray(raffiaField?.panels)
    ? raffiaField.panels
    : Array.isArray(dshField?.panels)
      ? dshField.panels
      : [];
  const out: PluginPanelRegistration[] = [];
  const resolvedRoot = path.resolve(pkgDir);
  for (const item of arr) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    const title = typeof rec.title === "string" ? rec.title.trim() : id;
    const relFile = typeof rec.file === "string" ? rec.file.trim() : "";
    const inlineHtml = typeof rec.html === "string" ? rec.html : undefined;
    if (!id || (!relFile && !inlineHtml)) continue;
    let filePath: string | undefined;
    if (relFile) {
      const candidate = path.resolve(pkgDir, relFile);
      if (!candidate.startsWith(resolvedRoot + path.sep)) continue;
      filePath = candidate;
    }
    out.push({
      id,
      pluginName: pkgName,
      title,
      ...(typeof rec.description === "string" ? { description: rec.description } : {}),
      ...(typeof rec.icon === "string" ? { icon: rec.icon } : {}),
      ...(filePath ? { filePath } : {}),
      ...(inlineHtml ? { html: inlineHtml } : {}),
    });
  }
  return out;
}
