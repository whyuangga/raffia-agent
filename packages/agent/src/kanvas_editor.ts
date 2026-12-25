/**
 * In-page part of Kanvas direct editing, added to board previews after the size reporter. Asleep until the app
 * sends {kanvas:1,type:"edit",on:true}. Then: hover outline, click = select (links/buttons of the design do not
 * fire), double-click = retype text in place, Delete / Ctrl+Z / Ctrl+D / Esc go to the app, the mouse wheel moves
 * the canvas. Only elements with data-kv (from the HTML file) can be selected. It talks to the app with
 * postMessage only; the app decides what is written to the file.
 *
 * Stage 3a: free elements (data-kv-free) can be dragged (with guide lines that snap to the section and to the other
 * parts; Alt = no snapping), resized with the corner handle (Shift = keep the shape) and nudged with the arrow keys.
 * "Place" mode (Tambah in the app) shows where a new part will land and reports the click with the look of that spot.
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
  // Canvas zoom (screen px per page px): guide snapping and the handle keep the same size on screen
  let z = 1;
  let placing: { kind: string; block: boolean; w: number; h: number } | null = null;
  let ghost: HTMLElement | null = null;
  let handle: HTMLElement | null = null;
  const guides: HTMLElement[] = [];
  let drag: {
    el: HTMLElement;
    mode: "move" | "size";
    sx: number;
    sy: number;
    left: number;
    top: number;
    w: number;
    h: number;
    r: { x: number; y: number; w: number; h: number };
    keepH: boolean;
    moved: boolean;
    id: number;
  } | null = null;
  let nudgeTimer = 0;
  const GUIDE = "#f2487b";
  // Per-board play/pause (app → {type:"motion", paused}): CSS animations and transitions, videos, and every
  // requestAnimationFrame loop (three.js, GSAP, Lenis, canvas…) wait while paused. Installed before the page's scripts.
  let paused = false;
  let pausedAnims: any[] = [];
  let pausedVideos: any[] = [];
  const rafQueue: { id: number; cb: any }[] = [];
  let rafSeq = 0;
  const rawRaf = typeof w.requestAnimationFrame === "function" ? w.requestAnimationFrame.bind(w) : null;
  const rawCancel = typeof w.cancelAnimationFrame === "function" ? w.cancelAnimationFrame.bind(w) : null;
  if (rawRaf && rawCancel) {
    w.requestAnimationFrame = (cb: any) => {
      if (!paused) return rawRaf(cb);
      rafSeq++;
      rafQueue.push({ id: -rafSeq, cb });
      return -rafSeq;
    };
    w.cancelAnimationFrame = (id: number) => {
      if (id < 0) {
        const i = rafQueue.findIndex((q) => q.id === id);
        if (i >= 0) rafQueue.splice(i, 1);
      } else rawCancel(id);
    };
  }
  const setPaused = (want: boolean) => {
    if (want === paused) return;
    paused = want;
    const old = document.getElementById("kv-pause");
    if (want) {
      const st = document.createElement("style");
      st.id = "kv-pause";
      // Running transitions jump to their end (entrance presets show their final look); keyframe animations stop
      st.textContent = "*,*::before,*::after{animation-play-state:paused!important;transition:none!important}";
      (document.head || document.documentElement).appendChild(st);
      try {
        pausedAnims = document.getAnimations().filter((a: any) => a.playState === "running");
        pausedAnims.forEach((a: any) => a.pause());
      } catch (e) {}
      pausedVideos = Array.from(document.querySelectorAll("video") as ArrayLike<any>).filter((v: any) => !v.paused);
      pausedVideos.forEach((v: any) => v.pause());
    } else {
      if (old) old.remove();
      pausedAnims.forEach((a: any) => {
        try {
          a.play();
        } catch (e) {}
      });
      pausedVideos.forEach((v: any) => {
        try {
          const r = v.play();
          if (r && r.catch) r.catch(() => {});
        } catch (e) {}
      });
      pausedAnims = [];
      pausedVideos = [];
      if (rawRaf) rafQueue.splice(0).forEach((q) => rawRaf(q.cb));
    }
  };
  /** Tweaks: the colours the page shows (not grey, black or white), most used first, and the sections' backgrounds */
  const look = () => {
    const count: Record<string, number> = {};
    const hex = (c: string): string | null => {
      const m = /^rgba?\(([^)]+)\)$/.exec(c || "");
      if (!m) return null;
      const p = m[1]!.split(/[\s,\/]+/).filter(Boolean).map(parseFloat);
      if (p.length < 3 || (p.length > 3 && p[3]! < 0.5)) return null;
      return "#" + p.slice(0, 3).map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, "0")).join("");
    };
    const add = (c: string, n: number) => {
      const h = hex(c);
      if (!h || n <= 0) return;
      const r = parseInt(h.slice(1, 3), 16);
      const g = parseInt(h.slice(3, 5), 16);
      const b = parseInt(h.slice(5, 7), 16);
      const mx = Math.max(r, g, b);
      const mn = Math.min(r, g, b);
      const l = (mx + mn) / 510;
      const sat = mx === mn ? 0 : (mx - mn) / (255 - Math.abs(mx + mn - 255));
      if (sat < 0.18 || l < 0.08 || l > 0.95) return;
      count[h] = (count[h] || 0) + n;
    };
    Array.from(document.querySelectorAll("body *") as ArrayLike<HTMLElement>).forEach((el) => {
      if (el.closest("[data-kv-ui]") || /^(SCRIPT|STYLE|TEMPLATE)$/.test(el.tagName)) return;
      const r = el.getBoundingClientRect();
      if (!r.width || !r.height) return;
      const cs = getComputedStyle(el);
      add(cs.backgroundColor, 1 + Math.min(30, Math.sqrt(r.width * r.height) / 40));
      let text = false;
      for (const n of Array.from(el.childNodes as ArrayLike<any>)) if (n.nodeType === 3 && n.textContent.trim()) text = true;
      if (text) add(cs.color, 1);
      if (parseFloat(cs.borderTopWidth) > 0) add(cs.borderTopColor, 1);
      if (el.tagName === "path" || el.tagName === "circle" || el.tagName === "rect" || el.tagName === "svg") {
        add(cs.fill, 1);
        add(cs.stroke, 1);
      }
    });
    const colors = Object.keys(count)
      .sort((a, b) => count[b]! - count[a]!)
      .slice(0, 6);
    const secs = Array.from(document.querySelectorAll("[data-section]") as ArrayLike<HTMLElement>).map((el) => hex(getComputedStyle(el).backgroundColor));
    const flow = document.querySelector("style[data-kv-flow]");
    const flowCols = flow ? (flow.textContent || "").match(/#[0-9a-f]{6}\b/gi) || [] : [];
    return {
      colors,
      sections: secs,
      body: hex(getComputedStyle(document.body).backgroundColor),
      flow: flow ? { mode: flow.getAttribute("data-kv-flow") === "gradient" ? "gradient" : "solid", a: flowCols[0] || null, b: flowCols[1] || null } : null,
    };
  };
  const post = (m: Record<string, unknown>) => parent.postMessage(Object.assign({ kanvas: 1 }, m), "*");
  const make = () => {
    if (ui) return;
    ui = document.createElement("div");
    ui.setAttribute("data-kv-ui", "");
    ui.style.cssText = "position:absolute;left:0;top:0;width:0;height:0;z-index:2147483647;pointer-events:none";
    hov = document.createElement("div");
    box = document.createElement("div");
    ghost = document.createElement("div");
    handle = document.createElement("div");
    ui.appendChild(hov);
    ui.appendChild(box);
    ui.appendChild(ghost);
    for (let i = 0; i < 4; i++) {
      const g = document.createElement("div");
      guides.push(g);
      ui.appendChild(g);
    }
    ui.appendChild(handle);
    handle.addEventListener("pointerdown", (e: Event) => {
      const el = find(selKv);
      if (!on || !el || !isFree(el) || e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      startDrag(el, "size", e);
      try {
        handle!.setPointerCapture(e.pointerId);
      } catch (err) {}
    });
    document.documentElement.appendChild(ui);
    paint();
  };
  const paint = () => {
    if (hov) hov.style.cssText = "position:absolute;box-sizing:border-box;border:1px solid " + color + ";pointer-events:none;display:none";
    if (box) box.style.cssText = "position:absolute;box-sizing:border-box;border:2px solid " + color + ";pointer-events:none;display:none";
    if (ghost) ghost.style.cssText = "position:absolute;box-sizing:border-box;pointer-events:none;display:none";
    if (handle) handle.style.cssText = "position:absolute;box-sizing:border-box;background:#fff;border:1.5px solid " + color + ";border-radius:2px;pointer-events:auto;cursor:nwse-resize;display:none";
    guides.forEach((g) => (g.style.cssText = "position:absolute;background:" + GUIDE + ";pointer-events:none;display:none"));
  };
  const isFree = (el: HTMLElement | null) => !!el && el.hasAttribute("data-kv-free");
  const pageRect = (el: Element) => {
    const r = el.getBoundingClientRect();
    return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height };
  };
  /** The corner handle of a picked free element (same size on screen at every zoom) */
  const placeHandle = () => {
    if (!handle) return;
    const el = find(selKv);
    if (!on || !el || !isFree(el) || editing) {
      handle.style.display = "none";
      return;
    }
    const r = pageRect(el);
    const s = 10 / z;
    handle.style.display = "block";
    handle.style.width = s + "px";
    handle.style.height = s + "px";
    handle.style.borderWidth = 1.5 / z + "px";
    handle.style.left = r.x + r.w - s / 2 + "px";
    handle.style.top = r.y + r.h - s / 2 + "px";
  };
  const hideGuides = () => guides.forEach((g) => (g.style.display = "none"));
  /** Box a part is placed in: its section (data-kv), or the page itself (-1) */
  const holderAt = (x: number, y: number): HTMLElement | null => {
    const hit = document.elementFromPoint(x, y) as HTMLElement | null;
    if (!hit || (hit.closest && hit.closest("[data-kv-ui]"))) return null;
    const s = sectionOf(hit);
    return s && s.hasAttribute("data-kv") ? s : null;
  };
  /** Lines to snap to: the box's edges and middle, and the edges / middles of the other parts in it */
  const linesIn = (holder: HTMLElement | null, skip: HTMLElement | null) => {
    const xs: number[] = [];
    const ys: number[] = [];
    const add = (r: { x: number; y: number; w: number; h: number }) => {
      xs.push(r.x, r.x + r.w / 2, r.x + r.w);
      ys.push(r.y, r.y + r.h / 2, r.y + r.h);
    };
    const hr = holder ? pageRect(holder) : { x: 0, y: 0, w: document.documentElement.scrollWidth, h: document.documentElement.scrollHeight };
    add(hr);
    const list = (holder || document.body).querySelectorAll("[data-kv]");
    let n = 0;
    for (let i = 0; i < list.length && n < 240; i++) {
      const el = list[i] as HTMLElement;
      if (el === skip || (skip && skip.contains(el)) || el === holder) continue;
      const r = pageRect(el);
      if (r.w < 2 || r.h < 2) continue;
      n++;
      add(r);
    }
    return { xs, ys, hr };
  };
  /** Snap a box to the nearest lines (within 6 screen px); shows the guide lines it snapped to */
  const snap = (r: { x: number; y: number; w: number; h: number }, lines: { xs: number[]; ys: number[]; hr: { x: number; y: number; w: number; h: number } }, edges: { x: number[]; y: number[] }) => {
    const th = 6 / z;
    let dx = 0;
    let dy = 0;
    let gx: number | null = null;
    let gy: number | null = null;
    let best = th + 1;
    for (const f of edges.x) {
      const at = r.x + r.w * f;
      for (const l of lines.xs) {
        const d = l - at;
        if (Math.abs(d) < best && Math.abs(d) <= th) {
          best = Math.abs(d);
          dx = d;
          gx = l;
        }
      }
    }
    best = th + 1;
    for (const f of edges.y) {
      const at = r.y + r.h * f;
      for (const l of lines.ys) {
        const d = l - at;
        if (Math.abs(d) < best && Math.abs(d) <= th) {
          best = Math.abs(d);
          dy = d;
          gy = l;
        }
      }
    }
    hideGuides();
    const t = 1 / z;
    const hr = lines.hr;
    if (gx !== null && guides[0]) {
      const g = guides[0];
      g.style.display = "block";
      g.style.left = gx - t / 2 + "px";
      g.style.width = t + "px";
      g.style.top = Math.min(hr.y, r.y + dy) + "px";
      g.style.height = Math.max(hr.y + hr.h, r.y + dy + r.h) - Math.min(hr.y, r.y + dy) + "px";
    }
    if (gy !== null && guides[1]) {
      const g = guides[1];
      g.style.display = "block";
      g.style.top = gy - t / 2 + "px";
      g.style.height = t + "px";
      g.style.left = Math.min(hr.x, r.x + dx) + "px";
      g.style.width = Math.max(hr.x + hr.w, r.x + dx + r.w) - Math.min(hr.x, r.x + dx) + "px";
    }
    return { dx, dy };
  };
  const startDrag = (el: HTMLElement, mode: "move" | "size", e: Event) => {
    const cs = getComputedStyle(el);
    const left = parseFloat(cs.left);
    const top = parseFloat(cs.top);
    drag = {
      el,
      mode,
      sx: e.clientX,
      sy: e.clientY,
      left: isFinite(left) ? left : el.offsetLeft,
      top: isFinite(top) ? top : el.offsetTop,
      w: el.offsetWidth,
      h: el.offsetHeight,
      r: pageRect(el),
      keepH: !!el.style.height,
      moved: false,
      id: e.pointerId,
    };
  };
  const seeThrough = (c: string) => !c || c === "transparent" || /^rgba\(.*,\s*0\)$/.test(c.replace(/\s+/g, " "));
  /** The look of a spot: font, text colour, background (first one that is not see-through), accent / radius of a button */
  const themeAt = (el: HTMLElement) => {
    let bg = "";
    let n: HTMLElement | null = el;
    while (n && n.nodeType === 1) {
      const c = getComputedStyle(n).backgroundColor;
      if (!seeThrough(c)) {
        bg = c;
        break;
      }
      n = n.parentElement;
    }
    const cs = getComputedStyle(el);
    const h = el.querySelector("h1,h2,h3") || document.querySelector("h1,h2,h3");
    let accent = "";
    let accentFg = "";
    let radius = "";
    const list = document.querySelectorAll("button, a, [class*=btn], [class*=button], [class*=cta]");
    for (let i = 0; i < list.length && i < 300; i++) {
      const b = list[i] as HTMLElement;
      if (b.closest("[data-kv-ui]")) continue;
      const s = getComputedStyle(b);
      if (seeThrough(s.backgroundColor) || s.backgroundColor === bg || b.offsetWidth < 24) continue;
      accent = s.backgroundColor;
      accentFg = s.color;
      radius = s.borderTopLeftRadius;
      break;
    }
    return { font: cs.fontFamily, headFont: h ? getComputedStyle(h).fontFamily : cs.fontFamily, fg: cs.color, bg: bg || "#ffffff", accent, accentFg, radius };
  };
  /** Where a click in Place mode puts the part (and the ghost that shows it) */
  const placeAt = (e: Event) => {
    if (!placing) return null;
    const x = e.clientX + scrollX;
    const y = e.clientY + scrollY;
    if (placing.block) {
      const all = Array.from(document.querySelectorAll("[data-section]") as ArrayLike<HTMLElement>);
      const list = all.length ? all : Array.from(document.body.children as ArrayLike<HTMLElement>).filter((el) => /^(SECTION|HEADER|FOOTER|NAV|MAIN)$/.test(el.tagName));
      let hit: HTMLElement | null = null;
      for (const s of list) {
        const r = pageRect(s);
        if (y >= r.y && y < r.y + r.h) hit = s;
      }
      if (!hit && list.length) hit = y < pageRect(list[0]!).y ? list[0]! : list[list.length - 1]!;
      if (!hit) return { block: true, line: document.documentElement.scrollHeight, msg: {} as Record<string, unknown>, holder: document.body };
      const r = pageRect(hit);
      const before = y < r.y + r.h / 2;
      const kv = hit.hasAttribute("data-kv") ? +hit.getAttribute("data-kv")! : null;
      return { block: true, line: before ? r.y : r.y + r.h, msg: kv === null ? {} : before ? { before: kv } : { after: kv }, holder: hit };
    }
    const holder = holderAt(e.clientX, e.clientY);
    const hr = holder ? pageRect(holder) : { x: 0, y: 0, w: 0, h: 0 };
    const w = placing.w;
    const h = placing.h;
    const r = { x: x - w / 2, y: y - h / 2, w, h };
    const s = e.altKey ? { dx: 0, dy: 0 } : snap(r, linesIn(holder, null), { x: [0, 0.5, 1], y: [0, 0.5, 1] });
    if (e.altKey) hideGuides();
    r.x += s.dx;
    r.y += s.dy;
    const bl = holder ? holder.clientLeft || 0 : 0;
    const bt = holder ? holder.clientTop || 0 : 0;
    return {
      block: false,
      rect: r,
      holder: holder || document.body,
      msg: {
        into: holder ? +holder.getAttribute("data-kv")! : -1,
        intoTag: holder ? holder.tagName.toLowerCase() : "",
        x: Math.round(r.x - hr.x - bl),
        y: Math.round(r.y - hr.y - bt),
        relative: holder ? getComputedStyle(holder).position === "static" : false,
      } as Record<string, unknown>,
    };
  };
  const showGhost = (e: Event) => {
    if (!ghost) return;
    const at = placeAt(e);
    if (!at) {
      ghost.style.display = "none";
      return;
    }
    ghost.style.display = "block";
    if (at.block) {
      const t = 3 / z;
      ghost.style.border = "0";
      ghost.style.background = color;
      ghost.style.left = "0px";
      ghost.style.width = document.documentElement.scrollWidth + "px";
      ghost.style.top = (at.line as number) - t / 2 + "px";
      ghost.style.height = t + "px";
    } else {
      const r = at.rect!;
      ghost.style.background = color + "22";
      ghost.style.border = 1.5 / z + "px dashed " + color;
      ghost.style.left = r.x + "px";
      ghost.style.top = r.y + "px";
      ghost.style.width = r.w + "px";
      ghost.style.height = r.h + "px";
    }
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
  const siblingMoves = (el: HTMLElement) => {
    const p = el.parentElement;
    if (!p) return { canMoveUp: false, canMoveDown: false };
    const kids = (Array.from(p.children as ArrayLike<any>) as any[]).filter((c) => c.hasAttribute("data-kv") && !c.hasAttribute("data-kv-ui") && !/^(SCRIPT|STYLE|NOSCRIPT|TEMPLATE)$/i.test(c.tagName));
    const idx = kids.indexOf(el);
    return { canMoveUp: idx > 0, canMoveDown: idx >= 0 && idx < kids.length - 1 };
  };
  const layerLabel = (el: HTMLElement) => {
    const sec = el.getAttribute("data-section");
    if (sec) return sec.slice(0, 36);
    const txt = (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 32);
    if (txt) return txt;
    if (el.id) return "#" + el.id.slice(0, 24);
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/)[0] : "";
    return cls ? "." + cls.slice(0, 24) : "<" + el.tagName.toLowerCase() + ">";
  };
  const layers = () => {
    if (!document.body) return [];
    let count = 0;
    const walk = (root: Element, depth: number): any[] => {
      if (count >= 160 || depth > 5) return [];
      const out: any[] = [];
      for (const child of Array.from(root.children)) {
        if (count >= 160) break;
        const h = child as HTMLElement;
        if (h.hasAttribute("data-kv-ui") || /^(SCRIPT|STYLE|NOSCRIPT|LINK|META|TEMPLATE)$/i.test(h.tagName)) continue;
        if (h.hasAttribute("data-kv")) {
          count++;
          const cs = getComputedStyle(h);
          const mv = siblingMoves(h);
          const kids = walk(h, depth + 1);
          out.push({
            kv: +h.getAttribute("data-kv")!,
            tag: h.tagName.toLowerCase(),
            label: layerLabel(h),
            hidden: cs.display === "none",
            section: h.hasAttribute("data-section") || root === document.body,
            canMoveUp: mv.canMoveUp,
            canMoveDown: mv.canMoveDown,
            ...(kids.length ? { children: kids } : {}),
          });
        } else {
          out.push(...walk(h, depth));
        }
      }
      return out;
    };
    return walk(document.body, 0);
  };
  const info = (el: HTMLElement) => {
    const cs = getComputedStyle(el);
    const s = sectionOf(el);
    const r = el.getBoundingClientRect();
    const mv = siblingMoves(el);
    return {
      type: "select",
      kv: +el.getAttribute("data-kv")!,
      tag: el.tagName.toLowerCase(),
      cls: (typeof el.className === "string" ? el.className : "").trim().slice(0, 80),
      id: el.id || "",
      text: (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 120),
      textOnly: textOnly(el),
      free: isFree(el),
      hidden: cs.display === "none",
      canMoveUp: mv.canMoveUp,
      canMoveDown: mv.canMoveDown,
      anim: (el.getAttribute("data-kv-anim") || "").slice(0, 20),
      cross: el.hasAttribute("data-kv-cross"),
      section: s && s.hasAttribute("data-kv") ? { kv: +s.getAttribute("data-kv")!, name: (s.getAttribute("data-section") || s.id || s.tagName.toLowerCase()).slice(0, 40) } : null,
      rect: { x: Math.round(r.left + scrollX), y: Math.round(r.top + scrollY), w: Math.round(r.width), h: Math.round(r.height) },
      style: {
        color: cs.color,
        background: cs.backgroundColor,
        fontFamily: cs.fontFamily,
        fontSize: parseFloat(cs.fontSize) || 16,
        fontWeight: cs.fontWeight,
        textAlign: cs.textAlign,
        padding: Math.max(0, Math.round(parseFloat(cs.paddingTop) || 0)),
        margin: Math.max(0, Math.round(parseFloat(cs.marginTop) || 0)),
        gap: Math.max(0, Math.round(parseFloat(cs.gap || cs.rowGap) || 0)),
      },
      fonts: fonts(),
    };
  };
  const select = (el: HTMLElement | null, tell: boolean) => {
    selKv = el ? +el.getAttribute("data-kv")! : null;
    place(box, el);
    place(hov, null);
    placeHandle();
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
      if (placing) {
        const at = placeAt(e);
        if (ghost) ghost.style.display = "none";
        hideGuides();
        if (at) post(Object.assign({ type: "drop", kind: placing.kind, block: placing.block, theme: themeAt(at.holder) }, at.msg));
        return;
      }
      if (editing) finish(true);
      select(target(e), true);
    },
    true
  );
  addEventListener(
    "dblclick",
    (e) => {
      if (!on || placing) return;
      e.preventDefault();
      e.stopPropagation();
      const el = target(e);
      if (!el) return;
      if (textOnly(el)) {
        start(el);
        placeHandle();
      }
      else post({ type: "hint", reason: "mixed" });
    },
    true
  );
  addEventListener(
    "pointermove",
    (e) => {
      if (!on) return;
      if (drag) {
        const d = drag;
        const dx = e.clientX - d.sx;
        const dy = e.clientY - d.sy;
        if (!d.moved && Math.abs(dx) + Math.abs(dy) < 3) return;
        if (!d.moved) {
          d.moved = true;
          document.documentElement.style.userSelect = "none";
          place(hov, null);
          // Captured only once it really moves, so a plain click still picks the part under the pointer
          try {
            if (d.mode === "move") d.el.setPointerCapture(d.id);
          } catch (err) {}
        }
        const holder = d.el.offsetParent as HTMLElement | null;
        const lines = linesIn(holder && holder !== document.body ? holder : null, d.el);
        if (d.mode === "move") {
          const r = { x: d.r.x + dx, y: d.r.y + dy, w: d.r.w, h: d.r.h };
          const s = e.altKey ? { dx: 0, dy: 0 } : snap(r, lines, { x: [0, 0.5, 1], y: [0, 0.5, 1] });
          if (e.altKey) hideGuides();
          d.el.style.left = Math.round(d.left + dx + s.dx) + "px";
          d.el.style.top = Math.round(d.top + dy + s.dy) + "px";
        } else {
          let w = Math.max(8, d.w + dx);
          let h = d.keepH ? Math.max(8, d.h + dy) : d.h;
          if (e.shiftKey && d.keepH && d.w > 0) h = Math.max(8, (w * d.h) / d.w);
          const r = { x: d.r.x, y: d.r.y, w, h };
          const s = e.altKey ? { dx: 0, dy: 0 } : snap(r, lines, { x: [1], y: d.keepH && !e.shiftKey ? [1] : [] });
          if (e.altKey) hideGuides();
          w = Math.round(w + s.dx);
          h = Math.round(h + s.dy);
          d.el.style.width = w + "px";
          if (d.keepH) d.el.style.height = h + "px";
        }
        place(box, d.el);
        placeHandle();
        return;
      }
      if (placing) {
        showGhost(e);
        return;
      }
      if (editing) return;
      const el = target(e);
      place(hov, el && el !== find(selKv) ? el : null);
    },
    true
  );
  // Free elements: press and drag to move (the click that follows still selects it)
  addEventListener(
    "pointerdown",
    (e) => {
      if (!on || editing || placing || e.button !== 0) return;
      const t = e.target as HTMLElement | null;
      if (!t || !t.closest || t.closest("[data-kv-ui]")) return;
      // A part inside a free element (a card's title) moves the whole free element
      const el = t.closest("[data-kv-free][data-kv]") as HTMLElement | null;
      if (!el) return;
      e.preventDefault();
      startDrag(el, "move", e);
    },
    true
  );
  const endDrag = (e: Event, commit: boolean) => {
    const d = drag;
    if (!d || (e && e.pointerId !== undefined && e.pointerId !== d.id)) return;
    drag = null;
    hideGuides();
    document.documentElement.style.userSelect = "";
    if (!d.moved) return;
    const el = d.el;
    if (!commit) {
      el.style.left = d.left + "px";
      el.style.top = d.top + "px";
      return;
    }
    const m: Record<string, unknown> = { type: "moved", kv: +el.getAttribute("data-kv")!, tag: el.tagName.toLowerCase(), x: parseFloat(el.style.left) || d.left, y: parseFloat(el.style.top) || d.top };
    if (d.mode === "size") {
      m.w = parseFloat(el.style.width) || d.w;
      if (d.keepH) m.h = parseFloat(el.style.height) || d.h;
    }
    // Sticks out of its section (above or below): the app lets it show over the edge
    const holder = el.offsetParent as HTMLElement | null;
    if (holder && holder !== document.body && !el.hasAttribute("data-kv-cross")) {
      const r = el.getBoundingClientRect();
      const pr = holder.getBoundingClientRect();
      if (r.top < pr.top - 1 || r.bottom > pr.bottom + 1) m.out = true;
    }
    post(m);
    // The click after a drag selects the element: keep it picked
    if (selKv !== m.kv) select(el, true);
  };
  addEventListener("pointerup", (e) => endDrag(e, true), true);
  addEventListener("pointercancel", (e) => endDrag(e, false), true);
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
      // Arrow keys nudge a picked free element (Shift = 10 px); written to the file a moment after the last press
      const sel = find(selKv);
      const arrow = /^Arrow(Left|Right|Up|Down)$/.exec(e.key);
      if (arrow && !ctrl && sel && isFree(sel) && !placing) {
        e.preventDefault();
        e.stopPropagation();
        const step = e.shiftKey ? 10 : 1;
        const cs = getComputedStyle(sel);
        const l = parseFloat(sel.style.left || cs.left) || 0;
        const t = parseFloat(sel.style.top || cs.top) || 0;
        const dir = arrow[1];
        sel.style.left = l + (dir === "Left" ? -step : dir === "Right" ? step : 0) + "px";
        sel.style.top = t + (dir === "Up" ? -step : dir === "Down" ? step : 0) + "px";
        place(box, sel);
        placeHandle();
        clearTimeout(nudgeTimer);
        nudgeTimer = w.setTimeout(() => post({ type: "moved", kv: +sel.getAttribute("data-kv")!, tag: sel.tagName.toLowerCase(), x: parseFloat(sel.style.left) || 0, y: parseFloat(sel.style.top) || 0 }), 400);
        return;
      }
      if (e.key === "Escape" && (placing || drag)) {
        e.preventDefault();
        e.stopPropagation();
        if (drag) endDrag({ pointerId: drag.id }, false);
        post({ type: "key", key: "Escape", ctrl: false, shift: false });
        return;
      }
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
      if (typeof d.z === "number" && d.z > 0.01 && d.z < 20) z = d.z;
      on = !!d.on;
      if (on) {
        make();
        paint();
        clearInterval(tick);
        // Animations and late layout move things: keep the outline on the element
        tick = w.setInterval(() => {
          if (drag) return;
          place(box, find(selKv));
          placeHandle();
        }, 400);
        const el = typeof d.sel === "number" ? find(d.sel) : null;
        select(el, typeof d.sel === "number");
        post({ type: "layers", tree: layers() });
      } else {
        clearInterval(tick);
        if (editing) finish(false);
        placing = null;
        document.documentElement.style.cursor = "";
        if (ghost) ghost.style.display = "none";
        hideGuides();
        select(null, false);
      }
    } else if (d.type === "layers") {
      post({ type: "layers", tree: layers() });
    } else if (d.type === "selectKv" && typeof d.kv === "number") {
      if (!on) {
        on = true;
        make();
        paint();
      }
      const el = find(d.kv);
      select(el, true);
    } else if (d.type === "motion") {
      setPaused(!!d.paused);
    } else if (d.type === "look") {
      post(Object.assign({ type: "look" }, look()));
    } else if (d.type === "zoom") {
      if (typeof d.z === "number" && d.z > 0.01 && d.z < 20) z = d.z;
      placeHandle();
    } else if (d.type === "place") {
      // Tambah: the next click puts this part here (Esc / the app ends it)
      placing = on && d.on && typeof d.kind === "string" ? { kind: d.kind, block: !!d.block, w: +d.w || 200, h: +d.h || 80 } : null;
      document.documentElement.style.cursor = placing ? "crosshair" : "";
      if (!placing) {
        if (ghost) ghost.style.display = "none";
        hideGuides();
      } else place(hov, null);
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
        placeHandle();
      }
    }
  });
}

/** Added to board previews (after KANVAS_SHIM) */
export const KANVAS_EDITOR = `<script>(${kanvasEditor.toString()})();</script>`;
