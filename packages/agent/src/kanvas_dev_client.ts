/**
 * Kanvas stage 6b: the script Raffia's preview proxy adds to an existing project's pages (never to its files).
 * It talks to the Kanvas with postMessage:
 *  - "pick" on/off from the Kanvas: hovering outlines the element, a click sends back where it is written
 *    (data-raffia-src from the .raffia Vite config, or React's own dev info), its tag, text, colours and font size;
 *  - "issue": page errors, and API calls that fail or need a login, so the Kanvas can explain them;
 *  - "ready" when the page has loaded (and whether it carries markers).
 */
export const DEV_CLIENT_JS = String.raw`(() => {
  if (window.__raffiaDev) return;
  window.__raffiaDev = 1;
  const send = (m) => { try { parent.postMessage(Object.assign({ raffiaDev: 1 }, m), "*"); } catch (e) {} };
  let picking = false, hover = null, chosen = null;
  const box = document.createElement("div");
  box.style.cssText = "position:fixed;pointer-events:none;z-index:2147483647;border:2px solid #b4692e;border-radius:3px;display:none;box-sizing:border-box";
  const sel = document.createElement("div");
  sel.style.cssText = box.style.cssText + ";border-color:#e5484d";
  const mount = () => { if (!box.isConnected && document.body) document.body.append(box, sel); };
  const place = (el, b) => {
    if (!el || !el.isConnected) { b.style.display = "none"; return; }
    const r = el.getBoundingClientRect();
    Object.assign(b.style, { display: "block", left: r.left + "px", top: r.top + "px", width: r.width + "px", height: r.height + "px" });
  };
  const fiberSource = (el) => {
    const key = Object.keys(el).find((k) => k.startsWith("__reactFiber$"));
    let f = key ? el[key] : null;
    for (let i = 0; f && i < 30; i++, f = f.return) {
      const s = f._debugSource;
      if (s && s.fileName) return s.fileName + ":" + s.lineNumber + ":" + (s.columnNumber || 1);
    }
    return null;
  };
  const target = (el) => {
    for (let e = el; e && e.nodeType === 1 && e !== document.documentElement; e = e.parentElement) {
      const src = e.getAttribute("data-raffia-src") || fiberSource(e);
      if (src) return { el: e, src };
    }
    return null;
  };
  const hex = (c) => {
    const m = /rgba?\((\d+),\s*(\d+),\s*(\d+)(?:,\s*([\d.]+))?/.exec(c || "");
    if (!m || m[4] === "0") return null;
    return "#" + [m[1], m[2], m[3]].map((v) => (+v).toString(16).padStart(2, "0")).join("");
  };
  const info = (t) => {
    const el = t.el, cs = getComputedStyle(el);
    const onlyText = el.children.length === 0;
    return {
      src: t.src,
      tag: el.tagName.toLowerCase(),
      text: onlyText ? (el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 2000) : "",
      color: hex(cs.color),
      background: hex(cs.backgroundColor),
      fontSize: Math.round(parseFloat(cs.fontSize) * 10) / 10,
      className: typeof el.className === "string" ? el.className.slice(0, 300) : "",
    };
  };
  addEventListener("mousemove", (e) => {
    if (!picking) return;
    const t = target(e.target);
    hover = t && t.el;
    mount();
    place(hover, box);
  }, true);
  const stop = (e) => { if (picking) { e.preventDefault(); e.stopPropagation(); } };
  addEventListener("mousedown", stop, true);
  addEventListener("mouseup", stop, true);
  addEventListener("click", (e) => {
    if (!picking) return;
    stop(e);
    const t = target(e.target);
    if (!t) { send({ type: "picked", none: true }); return; }
    chosen = t.el;
    mount();
    place(chosen, sel);
    send(Object.assign({ type: "picked" }, info(t)));
  }, true);
  addEventListener("scroll", () => { place(hover, box); place(chosen, sel); }, true);
  addEventListener("resize", () => { place(hover, box); place(chosen, sel); });
  addEventListener("message", (e) => {
    const d = e.data;
    if (!d || d.raffiaDev !== 1) return;
    if (d.type === "pick") {
      picking = !!d.on;
      if (!picking) { hover = null; chosen = null; place(null, box); place(null, sel); }
    } else if (d.type === "refresh" && chosen) {
      // After a hot update: the same element again (by its marker), with its new look
      const src = chosen.getAttribute && chosen.getAttribute("data-raffia-src");
      const again = src ? document.querySelector('[data-raffia-src="' + CSS.escape(src) + '"]') : chosen.isConnected ? chosen : null;
      if (again) { chosen = again; place(chosen, sel); send(Object.assign({ type: "picked", refresh: true }, info({ el: again, src: src || fiberSource(again) || "" }))); }
    }
  });
  addEventListener("keydown", (e) => { if (e.key === "Escape" && picking) send({ type: "escape" }); }, true);
  // Problems the Kanvas can explain in plain words
  let issues = 0;
  const issue = (kind, message) => { if (issues++ < 20) send({ type: "issue", kind, message: String(message || "").slice(0, 300) }); };
  addEventListener("error", (e) => { if (e.message) issue("error", e.message); });
  addEventListener("unhandledrejection", (e) => issue("error", (e.reason && e.reason.message) || e.reason));
  const of = window.fetch;
  if (of) window.fetch = function (input, init) {
    const url = typeof input === "string" ? input : (input && input.url) || "";
    return of.apply(this, arguments).then((r) => {
      if (r.status === 401 || r.status === 403) issue("login", r.status + " " + url);
      else if (r.status >= 500) issue("backend", r.status + " " + url);
      return r;
    }, (err) => { issue("backend", url + " — " + ((err && err.message) || err)); throw err; });
  };
  const ready = () => send({ type: "ready", markers: !!document.querySelector("[data-raffia-src]"), title: document.title });
  addEventListener("load", () => setTimeout(ready, 600));
  if (document.readyState === "complete") setTimeout(ready, 600);
})();`;
