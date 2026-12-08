/**
 * In-page part of Kanvas direct editing, added to board previews after the size reporter. Asleep until the app
 * sends {kanvas:1,type:"edit",on:true}. Then: hover outline, click = select (links/buttons of the design do not
 * fire), double-click = retype text in place, Delete / Ctrl+Z / Ctrl+D / Esc go to the app, the mouse wheel moves
 * the canvas. Only elements with data-kv (from the HTML file) can be selected. It talks to the app with
 * postMessage only; the app decides what is written to the file.
 */

/* Browser globals: this function runs inside the board page, not in Node (only its source text is used here) */
declare const window: any, document: any, parent: any, scrollX: number, scrollY: number;
declare function getComputedStyle(el: any): any;
declare function getSelection(): any;
declare function addEventListener(type: string, fn: (e: any) => void, opts?: any): void;
type HTMLElement = any;
type Element = any;
type Node = any;
type Event = any;
function kanvasEditor(this: void) {
  if (window.parent === window) return;
  const w = window as any;
  let on = false;
  let color = "#b4692e";
  let selKv: number | null = null;
  let editing: HTMLElement | null = null;
  let orig = "";
  let origText = "";
  let ui: HTMLElement | null = null;
  let hov: HTMLElement | null = null;
  let box: HTMLElement | null = null;
  let tick = 0;
  const post = (m: Record<string, unknown>) => parent.postMessage(Object.assign({ kanvas: 1 }, m), "*");
  const make = () => {
    if (ui) return;
    ui = document.createElement("div");
    ui.setAttribute("data-kv-ui", "");
    ui.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none";
    hov = document.createElement("div");
    box = document.createElement("div");
    ui.appendChild(hov);
    ui.appendChild(box);
    document.documentElement.appendChild(ui);
    paint();
  };
  const paint = () => {
    if (hov) hov.style.cssText = "position:absolute;box-sizing:border-box;border:1px solid " + color + ";pointer-events:none;display:none";
    if (box) box.style.cssText = "position:absolute;box-sizing:border-box;border:2px solid " + color + ";pointer-events:none;display:none";
  };
  const place = (d: HTMLElement | null, el: Element | null) => {
    if (!d) return;
    if (!el) {
      d.style.display = "none";
      return;
    }
    const r = el.getBoundingClientRect();
    d.style.display = "block";
    d.style.left = r.left + scrollX + "px";
    d.style.top = r.top + scrollY + "px";
    d.style.width = r.width + "px";
    d.style.height = r.height + "px";
  };
  const find = (kv: number | null) => (kv === null ? null : (document.querySelector('[data-kv="' + kv + '"]') as HTMLElement | null));
  const target = (e: Event): HTMLElement | null => {
    const t = e.target as HTMLElement | null;
    if (!t || !t.closest || t.closest("[data-kv-ui]")) return null;
    return t.closest("[data-kv]") as HTMLElement | null;
  };
  const textOnly = (el: HTMLElement) => {
    if (/^(img|svg|video|canvas|iframe|input|select|textarea|br|hr|picture|audio|object|embed)$/i.test(el.tagName)) return false;
    for (const n of Array.from(el.childNodes as ArrayLike<any>)) {
      if (n.nodeType === 1 && (n as Element).tagName !== "BR") return false;
    }
    return (el.textContent || "").trim().length > 0;
  };
  const sectionOf = (el: HTMLElement): HTMLElement | null => {
    const s = el.closest("[data-section]") as HTMLElement | null;
    if (s) return s;
    let c: HTMLElement | null = el;
    while (c && c.parentElement && c.parentElement !== document.body) c = c.parentElement;
    return c && c.parentElement === document.body ? c : null;
  };
  const fonts = () => {
    const seen: string[] = [];
    const add = (f: string) => {
      const name = (f || "").split(",")[0]!.trim().replace(/^["']|["']$/g, "");
      if (name && seen.indexOf(name) < 0 && seen.length < 12) seen.push(name);
    };
    ["body", "h1", "h2", "h3", "p", "button"].forEach((q) => {
      const el = document.querySelector(q);
      if (el) add(getComputedStyle(el).fontFamily);
    });
    try {
      (document as any).fonts.forEach((f: any) => add(f.family));
    } catch (e) {}
    return seen;
  };
  const info = (el: HTMLElement) => {
    const cs = getComputedStyle(el);
    const s = sectionOf(el);
    const r = el.getBoundingClientRect();
    return {
      type: "select",
      kv: +el.getAttribute("data-kv")!,
      tag: el.tagName.toLowerCase(),
      cls: (typeof el.className === "string" ? el.className : "").trim().slice(0, 80),
      id: el.id || "",
      text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120),
      textOnly: textOnly(el),
      section: s && s.hasAttribute("data-kv") ? { kv: +s.getAttribute("data-kv")!, name: (s.getAttribute("data-section") || s.id || s.tagName.toLowerCase()).slice(0, 40) } : null,
      rect: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
      style: {
        color: cs.color,
        background: cs.backgroundColor,
        fontFamily: cs.fontFamily,
        fontSize: parseFloat(cs.fontSize) || 16,
        fontWeight: cs.fontWeight,
        textAlign: cs.textAlign,
      },
      fonts: fonts(),
    };
  };
  const select = (el: HTMLElement | null, tell: boolean) => {
    selKv = el ? +el.getAttribute("data-kv")! : null;
    place(box, el);
    place(hov, null);
    if (tell) post(el ? info(el) : { type: "select", kv: null });
  };
  const finish = (commit: boolean) => {
    const el = editing;
    if (!el) return;
    editing = null;
    el.removeAttribute("contenteditable");
    const text = el.innerText.replace(/\u00a0/g, " ").replace(/\n+$/, "");
    if (commit && text !== origText) post({ type: "text", kv: +el.getAttribute("data-kv")!, tag: el.tagName.toLowerCase(), text });
    else el.innerHTML = orig;
    place(box, el);
  };
  const start = (el: HTMLElement) => {
    editing = el;
    orig = el.innerHTML;
    origText = el.innerText.replace(/\u00a0/g, " ").replace(/\n+$/, "");
    el.setAttribute("contenteditable", "plaintext-only");
    if (el.contentEditable !== "plaintext-only") el.setAttribute("contenteditable", "true");
    el.focus();
    try {
      const r = document.createRange();
      r.selectNodeContents(el);
      const s = getSelection()!;
      s.removeAllRanges();
      s.addRange(r);
    } catch (e) {}
  };
  const swallow = (e: Event) => {
    if (!on) return;
    if (editing && editing.contains(e.target as Node)) return;
    e.stopPropagation();
    if (e.type !== "pointerdown" && e.type !== "touchstart") e.preventDefault();
  };
  ["pointerdown", "mousedown", "mouseup", "pointerup", "touchstart", "submit", "auxclick", "contextmenu"].forEach((t) => addEventListener(t, swallow, true));
  addEventListener(
    "click",
    (e) => {
      if (!on) return;
      if (editing && editing.contains(e.target as Node)) return;
      e.preventDefault();
      e.stopPropagation();
      if (editing) finish(true);
      select(target(e), true);
    },
    true
  );
  addEventListener(
    "dblclick",
    (e) => {
      if (!on) return;
      e.preventDefault();
      e.stopPropagation();
      const el = target(e);
      if (!el) return;
      if (textOnly(el)) start(el);
      else post({ type: "hint", reason: "mixed" });
    },
    true
  );
  addEventListener(
    "pointermove",
    (e) => {
      if (!on || editing) return;
      const el = target(e);
      place(hov, el && el !== find(selKv) ? el : null);
    },
    true
  );
  document.addEventListener("pointerleave", () => place(hov, null));
  addEventListener(
    "keydown",
    (e) => {
      if (!on) return;
      if (editing) {
        if (e.key === "Enter" && !e.shiftKey) {
          e.preventDefault();
          finish(true);
        } else if (e.key === "Escape") {
          e.preventDefault();
          finish(false);
        }
        e.stopPropagation();
        return;
      }
      const ctrl = e.ctrlKey || e.metaKey;
      if (e.key === "Delete" || e.key === "Backspace" || e.key === "Escape" || (ctrl && /^[zyd]$/i.test(e.key))) {
        e.preventDefault();
        e.stopPropagation();
        post({ type: "key", key: e.key, ctrl, shift: e.shiftKey });
      }
    },
    true
  );
  addEventListener(
    "wheel",
    (e) => {
      if (!on) return;
      e.preventDefault();
      e.stopPropagation();
      post({ type: "wheel", dx: e.deltaX, dy: e.deltaY, mode: e.deltaMode, ctrl: e.ctrlKey || e.metaKey, shift: e.shiftKey, x: e.clientX, y: e.clientY });
    },
    { capture: true, passive: false }
  );
  addEventListener("message", (e) => {
    if (e.source !== parent) return;
    const d = e.data;
    if (!d || d.kanvas !== 1) return;
    if (d.type === "edit") {
      if (typeof d.color === "string" && /^#[0-9a-f]{3,8}$/i.test(d.color)) color = d.color;
      on = !!d.on;
      if (on) {
        make();
        paint();
        clearInterval(tick);
        // Animations and late layout move things: keep the outline on the element
        tick = w.setInterval(() => place(box, find(selKv)), 400);
        const el = typeof d.sel === "number" ? find(d.sel) : null;
        select(el, typeof d.sel === "number");
      } else {
        clearInterval(tick);
        if (editing) finish(false);
        select(null, false);
      }
    } else if (d.type === "text-edit" && on) {
      // "Ubah teks" in the app: type right in the page
      const el = find(d.kv);
      if (el && textOnly(el)) start(el);
      else post({ type: "hint", reason: "mixed" });
    } else if (d.type === "style" && on) {
      // Live preview while a colour or size is being picked (the file is written when it is chosen)
      const el = find(d.kv);
      if (el && d.styles && typeof d.styles === "object") {
        for (const k of Object.keys(d.styles)) {
          const v = d.styles[k];
          if (typeof v === "string") el.style.setProperty(k, v);
          else el.style.removeProperty(k);
        }
        place(box, el);
      }
    }
  });
}

/** Added to board previews (after KANVAS_SHIM) */
export const KANVAS_EDITOR = `<script>(${kanvasEditor.toString()})();</script>`;
