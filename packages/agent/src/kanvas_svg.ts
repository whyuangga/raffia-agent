/**
 * Kanvas SVG download: the board's page redrawn as SVG shapes inside the headless browser (boxes with their colour,
 * gradient, border and rounded corners, text lines with their font, pictures, inline SVG icons and canvases).
 * Meant for logos, icons and simple graphics: shadows, blur, filters and pseudo-elements are left out.
 *
 * SVG_JS is plain browser JavaScript (no TypeScript) run with page.evaluate; it gets the region to draw
 * ({ x, y, w, h, transparent }) and returns the SVG text. Pictures keep their URLs; the server turns the work
 * folder's ones into data: URLs (inlinePictures), so the file opens anywhere.
 */

export interface SvgRegion {
  x: number;
  y: number;
  w: number;
  h: number;
  transparent: boolean;
  /** Only this element (and what is inside it) */
  pick?: string;
}

export const SVG_JS = String.raw`(function (R) {
  var out = [], defs = [], uid = 0, count = 0;
  var MAX = 25000;
  function esc(s) { return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;"); }
  function num(v) { return Math.round(v * 100) / 100; }
  var cv = document.createElement("canvas"); cv.width = cv.height = 1;
  var cx = cv.getContext("2d", { willReadFrequently: true });
  var cache = {};
  function color(c) {
    if (!c) return null;
    if (cache[c] !== undefined) return cache[c];
    var r = null;
    if (c !== "transparent" && c !== "none" && !/^rgba\([^)]*,\s*0\)$/.test(c)) {
      cx.clearRect(0, 0, 1, 1);
      cx.fillStyle = "rgba(0,0,0,0)";
      cx.fillStyle = c;
      cx.fillRect(0, 0, 1, 1);
      var d = cx.getImageData(0, 0, 1, 1).data;
      if (d[3] > 0) r = { c: "rgb(" + d[0] + "," + d[1] + "," + d[2] + ")", a: d[3] / 255 };
    }
    cache[c] = r;
    return r;
  }
  function paint(attr, c, op) {
    var k = color(c);
    if (!k) return null;
    var a = k.a * op;
    return attr + '="' + k.c + '"' + (a < 0.999 ? " " + attr + '-opacity="' + num(a) + '"' : "");
  }
  function split(s) {
    var parts = [], depth = 0, cur = "";
    for (var i = 0; i < s.length; i++) {
      var ch = s[i];
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) { parts.push(cur.trim()); cur = ""; } else cur += ch;
    }
    if (cur.trim()) parts.push(cur.trim());
    return parts;
  }
  function stops(parts) {
    var list = parts.map(function (p) {
      var m = /^(.*?)(?:\s+(-?[\d.]+)%)?(?:\s+(-?[\d.]+)%)?$/.exec(p);
      return { c: m ? m[1] : p, at: m && m[2] !== undefined ? parseFloat(m[2]) / 100 : null };
    });
    if (!list.length) return "";
    if (list[0].at === null) list[0].at = 0;
    if (list[list.length - 1].at === null) list[list.length - 1].at = 1;
    for (var i = 1; i < list.length - 1; i++) {
      if (list[i].at !== null) continue;
      var j = i; while (list[j].at === null) j++;
      var a = list[i - 1].at, b = list[j].at;
      for (var k = i; k < j; k++) list[k].at = a + (b - a) * (k - i + 1) / (j - i + 1);
    }
    return list.map(function (s) {
      var k = color(s.c);
      if (!k) return '<stop offset="' + num(Math.max(0, Math.min(1, s.at))) + '" stop-color="#000" stop-opacity="0"/>';
      return '<stop offset="' + num(Math.max(0, Math.min(1, s.at))) + '" stop-color="' + k.c + '"' + (k.a < 0.999 ? ' stop-opacity="' + num(k.a) + '"' : "") + "/>";
    }).join("");
  }
  var SIDES = { "to top": 0, "to right": 90, "to bottom": 180, "to left": 270, "to top right": 45, "to right top": 45, "to bottom right": 135, "to right bottom": 135, "to bottom left": 225, "to left bottom": 225, "to top left": 315, "to left top": 315 };
  function gradient(g, x, y, w, h) {
    var m = /^(repeating-)?(linear|radial)-gradient\((.*)\)$/.exec(g);
    if (!m || m[1]) return null;
    var parts = split(m[3]);
    var id = "kvg" + (++uid);
    if (m[2] === "linear") {
      var ang = 180;
      if (/^(-?[\d.]+)(deg|turn|rad|grad)$/.test(parts[0])) {
        var v = parseFloat(parts[0]), u = /[a-z]+$/.exec(parts[0])[0];
        ang = u === "turn" ? v * 360 : u === "rad" ? v * 180 / Math.PI : u === "grad" ? v * 0.9 : v;
        parts.shift();
      } else if (/^to /.test(parts[0])) {
        var side = parts.shift();
        ang = SIDES[side] !== undefined ? SIDES[side] : 180;
        if (/ /.test(side.slice(3))) ang = (side.indexOf("top") >= 0 ? (side.indexOf("right") >= 0 ? 90 - Math.atan2(h, w) * 180 / Math.PI : 270 + Math.atan2(h, w) * 180 / Math.PI) : (side.indexOf("right") >= 0 ? 90 + Math.atan2(h, w) * 180 / Math.PI : 270 - Math.atan2(h, w) * 180 / Math.PI));
      }
      var a = ang * Math.PI / 180, dx = Math.sin(a), dy = -Math.cos(a);
      var len = Math.abs(w * dx) + Math.abs(h * dy);
      var cxp = x + w / 2, cyp = y + h / 2;
      defs.push('<linearGradient id="' + id + '" gradientUnits="userSpaceOnUse" x1="' + num(cxp - dx * len / 2) + '" y1="' + num(cyp - dy * len / 2) + '" x2="' + num(cxp + dx * len / 2) + '" y2="' + num(cyp + dy * len / 2) + '">' + stops(parts) + "</linearGradient>");
    } else {
      if (parts.length && !color(parts[0].replace(/\s+-?[\d.]+%.*$/, ""))) parts.shift();
      defs.push('<radialGradient id="' + id + '" cx="50%" cy="50%" r="50%">' + stops(parts) + "</radialGradient>");
    }
    return id;
  }
  function radius(cs, w, h) {
    var s = cs.borderTopLeftRadius || "0";
    var v = parseFloat(s) || 0;
    if (s.indexOf("%") >= 0) v = v / 100 * Math.min(w, h);
    return Math.max(0, Math.min(v, w / 2, h / 2));
  }
  function rectAttrs(x, y, w, h, rx) {
    return 'x="' + num(x) + '" y="' + num(y) + '" width="' + num(w) + '" height="' + num(h) + '"' + (rx > 0 ? ' rx="' + num(rx) + '"' : "");
  }
  function clipFor(x, y, w, h, rx) {
    var id = "kvc" + (++uid);
    defs.push('<clipPath id="' + id + '"><rect ' + rectAttrs(x, y, w, h, rx) + "/></clipPath>");
    return id;
  }
  function picture(href, x, y, w, h, fit, rx, op) {
    if (!href) return;
    var par = fit === "contain" || fit === "scale-down" || fit === "none" ? "xMidYMid meet" : fit === "cover" ? "xMidYMid slice" : "none";
    var clip = rx > 0 ? ' clip-path="url(#' + clipFor(x, y, w, h, rx) + ')"' : "";
    out.push('<image href="' + esc(href) + '" ' + rectAttrs(x, y, w, h, 0) + ' preserveAspectRatio="' + par + '"' + clip + (op < 0.999 ? ' opacity="' + num(op) + '"' : "") + "/>");
  }
  var textFill = new Map();
  function box(el, cs, x, y, w, h, op) {
    var rx = radius(cs, w, h);
    var clipText = (cs.webkitBackgroundClip || cs.backgroundClip) === "text";
    var bg = paint("fill", cs.backgroundColor, op);
    if (bg && !clipText) out.push("<rect " + rectAttrs(x, y, w, h, rx) + " " + bg + "/>");
    var bi = cs.backgroundImage;
    if (bi && bi !== "none") {
      split(bi).reverse().forEach(function (layer) {
        if (/gradient\(/.test(layer)) {
          var id = gradient(layer, x, y, w, h);
          if (!id) return;
          if (clipText) textFill.set(el, 'fill="url(#' + id + ')"');
          else out.push("<rect " + rectAttrs(x, y, w, h, rx) + ' fill="url(#' + id + ')"' + (op < 0.999 ? ' opacity="' + num(op) + '"' : "") + "/>");
        } else if (!clipText) {
          var m = /^url\("?(.*?)"?\)$/.exec(layer);
          if (m) picture(m[1], x, y, w, h, cs.backgroundSize === "contain" ? "contain" : "cover", rx, op);
        }
      });
    }
    var bw = [cs.borderTopWidth, cs.borderRightWidth, cs.borderBottomWidth, cs.borderLeftWidth].map(function (v) { return parseFloat(v) || 0; });
    var bs = [cs.borderTopStyle, cs.borderRightStyle, cs.borderBottomStyle, cs.borderLeftStyle];
    var bc = [cs.borderTopColor, cs.borderRightColor, cs.borderBottomColor, cs.borderLeftColor];
    var dash = function (st, wd) { return st === "dashed" ? ' stroke-dasharray="' + num(wd * 3) + " " + num(wd * 2) + '"' : st === "dotted" ? ' stroke-dasharray="' + num(wd) + " " + num(wd) + '"' : ""; };
    if (bw[0] > 0 && bw.every(function (v) { return v === bw[0]; }) && bs.every(function (v) { return v === bs[0]; }) && bc.every(function (v) { return v === bc[0]; })) {
      var st = paint("stroke", bc[0], op);
      if (st && bs[0] !== "none" && bs[0] !== "hidden") out.push("<rect " + rectAttrs(x + bw[0] / 2, y + bw[0] / 2, w - bw[0], h - bw[0], Math.max(0, rx - bw[0] / 2)) + ' fill="none" ' + st + ' stroke-width="' + num(bw[0]) + '"' + dash(bs[0], bw[0]) + "/>");
    } else {
      var lines = [[x, y + bw[0] / 2, x + w, y + bw[0] / 2], [x + w - bw[1] / 2, y, x + w - bw[1] / 2, y + h], [x, y + h - bw[2] / 2, x + w, y + h - bw[2] / 2], [x + bw[3] / 2, y, x + bw[3] / 2, y + h]];
      for (var i = 0; i < 4; i++) {
        if (!(bw[i] > 0) || bs[i] === "none" || bs[i] === "hidden") continue;
        var s2 = paint("stroke", bc[i], op);
        if (s2) out.push('<line x1="' + num(lines[i][0]) + '" y1="' + num(lines[i][1]) + '" x2="' + num(lines[i][2]) + '" y2="' + num(lines[i][3]) + '" ' + s2 + ' stroke-width="' + num(bw[i]) + '"' + dash(bs[i], bw[i]) + "/>");
      }
    }
    return rx;
  }
  var SVG_DEFAULT = { "stroke-width": "1px", "stroke-linecap": "butt", "stroke-linejoin": "miter", "stroke-dasharray": "none", "fill-rule": "nonzero", "opacity": "1", "fill-opacity": "1", "stroke-opacity": "1", "text-anchor": "start", "stroke": "none" };
  var SVG_PROPS = ["fill", "stroke", "stroke-width", "stroke-linecap", "stroke-linejoin", "stroke-dasharray", "fill-rule", "opacity", "fill-opacity", "stroke-opacity", "font-family", "font-size", "font-weight", "text-anchor"];
  function inlineSvg(el, cs, x, y, w, h, op) {
    var copy = el.cloneNode(true);
    var src = [el].concat([].slice.call(el.querySelectorAll("*")));
    var dst = [copy].concat([].slice.call(copy.querySelectorAll("*")));
    for (var i = 0; i < src.length && i < dst.length; i++) {
      var s = getComputedStyle(src[i]);
      var isText = /^(text|tspan|textPath)$/i.test(src[i].tagName);
      var up = i > 0 && src[i].parentElement ? getComputedStyle(src[i].parentElement) : null;
      SVG_PROPS.forEach(function (p) {
        var v = s.getPropertyValue(p);
        // Same as what it inherits (or the default on the outer svg): no attribute needed
        if (!v || (up ? up.getPropertyValue(p) === v && p !== "opacity" : SVG_DEFAULT[p] === v)) return;
        if (p === "opacity" && v === "1") return;
        if (/^(font-|text-anchor)/.test(p) && !isText) return;
        if (p === "fill" || p === "stroke") {
          if (/^url\(/.test(v)) v = v.replace(/^url\("?(.*?)"?\)$/, "url($1)").replace(/url\([^#]*#/, "url(#");
          else if (v !== "none") {
            var k = color(v);
            if (!k) v = "none";
            else { v = k.c; if (k.a < 0.999) dst[i].setAttribute(p + "-opacity", num(k.a)); }
          }
        }
        dst[i].setAttribute(p, v);
      });
      dst[i].removeAttribute("class");
      dst[i].removeAttribute("style");
    }
    copy.setAttribute("x", num(x)); copy.setAttribute("y", num(y));
    copy.setAttribute("width", num(w)); copy.setAttribute("height", num(h));
    if (op < 0.999) copy.setAttribute("opacity", num(op)); else copy.removeAttribute("opacity");
    out.push(new XMLSerializer().serializeToString(copy));
  }
  var mc = document.createElement("canvas").getContext("2d");
  function caseOf(s, tf) {
    return tf === "uppercase" ? s.toUpperCase() : tf === "lowercase" ? s.toLowerCase() : tf === "capitalize" ? s.replace(/(^|\s)(\S)/g, function (a, b, c) { return b + c.toUpperCase(); }) : s;
  }
  function text(node, el, cs, op) {
    var t = node.nodeValue;
    if (!t || !/\S/.test(t)) return;
    var fill = textFill.get(el) || paint("fill", cs.color, op);
    if (!fill) return;
    var range = document.createRange();
    var pre = /^pre/.test(cs.whiteSpace);
    var runs = [];
    var first = t.search(/\S/), last = t.length - (t.length - t.replace(/\s+$/, "").length);
    range.setStart(node, first); range.setEnd(node, last);
    var rects = range.getClientRects();
    if (!rects.length) return;
    if (rects.length === 1) runs.push({ r: rects[0], s: t.slice(first, last) });
    else {
      var re = /\S+/g, m, cur = null;
      while ((m = re.exec(t))) {
        range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
        var rr = range.getClientRects();
        if (!rr.length) continue;
        var a = rr[0];
        if (cur && Math.abs(a.top - cur.r.top) < 2 && a.left >= cur.right - 1) { cur.s += t.slice(cur.end, m.index) + m[0]; cur.right = a.right; cur.end = m.index + m[0].length; }
        else { cur = { r: a, s: m[0], right: a.right, end: m.index + m[0].length }; runs.push(cur); }
      }
    }
    mc.font = cs.fontStyle + " " + cs.fontWeight + " " + cs.fontSize + " " + cs.fontFamily;
    var fm = mc.measureText("Hg");
    var asc = fm.fontBoundingBoxAscent || parseFloat(cs.fontSize) * 0.8, desc = fm.fontBoundingBoxDescent || parseFloat(cs.fontSize) * 0.2;
    var ls = parseFloat(cs.letterSpacing) || 0;
    runs.forEach(function (u) {
      var x0 = u.r.left + scrollX - R.x, top = u.r.top + scrollY - R.y;
      var w0 = (u.right !== undefined ? u.right : u.r.right) - u.r.left;
      if (!tdepth && (top > R.h || top + u.r.height < 0 || x0 > R.w || x0 + w0 < 0)) return;
      var s = caseOf(pre ? u.s : u.s.replace(/\s+/g, " "), cs.textTransform);
      out.push('<text x="' + num(x0) + '" y="' + num(top + (u.r.height - (asc + desc)) / 2 + asc) + '" font-family="' + esc(cs.fontFamily) + '" font-size="' + num(parseFloat(cs.fontSize)) + '" font-weight="' + esc(cs.fontWeight) + '"' + (cs.fontStyle !== "normal" ? ' font-style="' + esc(cs.fontStyle) + '"' : "") + (ls ? ' letter-spacing="' + num(ls) + '"' : "") + (s.length > 1 && w0 > 0 ? ' textLength="' + num(w0) + '" lengthAdjust="spacing"' : "") + " " + fill + ' xml:space="preserve">' + esc(s) + "</text>");
    });
  }
  // CSS transforms (rotate, scale, ...): the element is measured untransformed and drawn inside an SVG <g transform>
  var tdepth = 0;
  function angle(v) {
    var m = /(-?[\d.]+)(deg|rad|turn|grad)?\s*$/.exec(v);
    if (!m) return 0;
    var n = parseFloat(m[1]);
    return m[2] === "rad" ? n * 180 / Math.PI : m[2] === "turn" ? n * 360 : m[2] === "grad" ? n * 0.9 : n;
  }
  function matrixOf(el, cs) {
    var tr = cs.transform, t = cs.translate, ro = cs.rotate, sc = cs.scale;
    var any = (tr && tr !== "none") || (t && t !== "none") || (ro && ro !== "none") || (sc && sc !== "none");
    if (!any || typeof DOMMatrix === "undefined") return null;
    var m = new DOMMatrix();
    try {
      if (t && t !== "none") { var tp = t.split(/\s+/).map(function (v) { return parseFloat(v) || 0; }); m = m.translate(tp[0] || 0, tp[1] || 0); }
      if (ro && ro !== "none" && !/^[xy]\s/.test(ro)) m = m.rotate(angle(ro));
      if (sc && sc !== "none") { var sp = sc.split(/\s+/).map(function (v) { return /%$/.test(v) ? parseFloat(v) / 100 : parseFloat(v); }); m = m.scale(isNaN(sp[0]) ? 1 : sp[0], isNaN(sp[1]) ? (isNaN(sp[0]) ? 1 : sp[0]) : sp[1]); }
      if (tr && tr !== "none") m = m.multiply(new DOMMatrix(tr));
    } catch (e) { return null; }
    if (m.is2D && m.isIdentity) return null;
    return m;
  }
  function walk(el, op) {
    if (++count > MAX) return;
    var cs = getComputedStyle(el);
    if (cs.display === "none") return;
    op = op * (parseFloat(cs.opacity) || 0);
    if (op <= 0.01) return;
    var tag = el.tagName.toLowerCase();
    if (tag === "script" || tag === "style" || tag === "template" || tag === "noscript" || tag === "head") return;
    var mx = el !== document.body && el !== document.documentElement ? matrixOf(el, cs) : null;
    var undo = null;
    if (mx) {
      var st = el.style, keep = ["transform", "translate", "rotate", "scale", "transition"].map(function (p) { return [p, st.getPropertyValue(p), st.getPropertyPriority(p)]; });
      st.setProperty("transition", "none", "important");
      ["transform", "translate", "rotate", "scale"].forEach(function (p) { st.setProperty(p, "none", "important"); });
      undo = function () { keep.forEach(function (k) { if (k[1]) st.setProperty(k[0], k[1], k[2]); else st.removeProperty(k[0]); }); };
      cs = getComputedStyle(el);
    }
    var shown = cs.visibility === "visible";
    var r = el.getBoundingClientRect();
    var x = r.left + scrollX - R.x, y = r.top + scrollY - R.y, w = r.width, h = r.height;
    if (mx) {
      var og = cs.transformOrigin.split(/\s+/).map(function (v) { return parseFloat(v) || 0; });
      var ox = x + og[0], oy = y + og[1];
      out.push('<g transform="translate(' + num(ox) + " " + num(oy) + ") matrix(" + [mx.a, mx.b, mx.c, mx.d, mx.e, mx.f].map(function (v) { return Math.round(v * 10000) / 10000; }).join(" ") + ") translate(" + num(-ox) + " " + num(-oy) + ')">');
      tdepth++;
    }
    try { draw(el, cs, op, tag, shown, x, y, w, h); }
    finally {
      if (mx) { tdepth--; out.push("</g>"); undo(); }
    }
  }
  function draw(el, cs, op, tag, shown, x, y, w, h) {
    var inside = w > 0 && h > 0 && (tdepth > 0 || (x < R.w && y < R.h && x + w > 0 && y + h > 0));
    var rx = 0;
    if (shown && inside && el !== document.body && el !== document.documentElement) rx = box(el, cs, x, y, w, h, op);
    if (tag === "svg") { if (shown && inside) inlineSvg(el, cs, x, y, w, h, op); return; }
    if (tag === "img") { if (shown && inside) picture(el.currentSrc || el.src, x, y, w, h, cs.objectFit, rx, op); return; }
    if (tag === "canvas") { if (shown && inside) { try { picture(el.toDataURL("image/png"), x, y, w, h, "fill", rx, op); } catch (e) {} } return; }
    if (tag === "video") { if (shown && inside && el.poster) picture(el.poster, x, y, w, h, cs.objectFit, rx, op); return; }
    if (tag === "iframe" || tag === "input" || tag === "textarea" || tag === "select") return;
    var clipped = el !== document.body && el !== document.documentElement && (/hidden|clip|auto|scroll/.test(cs.overflowX) || /hidden|clip|auto|scroll/.test(cs.overflowY));
    if (clipped && w > 0 && h > 0) out.push('<g clip-path="url(#' + clipFor(x, y, w, h, rx) + ')">');
    for (var c = el.firstChild; c; c = c.nextSibling) {
      if (c.nodeType === 1) walk(c, op);
      else if (c.nodeType === 3 && shown) text(c, el, cs, op);
    }
    if (clipped && w > 0 && h > 0) out.push("</g>");
  }
  scrollTo(0, 0);
  var start = R.pick ? document.querySelector(R.pick) : document.body;
  if (!R.transparent) {
    var bgc = color(getComputedStyle(document.documentElement).backgroundColor) || color(getComputedStyle(document.body).backgroundColor);
    out.push('<rect x="0" y="0" width="' + num(R.w) + '" height="' + num(R.h) + '" fill="' + (bgc ? bgc.c : "#fff") + '"/>');
  }
  if (start) {
    var op0 = 1;
    for (var p = start.parentElement; p; p = p.parentElement) op0 *= parseFloat(getComputedStyle(p).opacity) || 0;
    if (start === document.body) { for (var k = start.firstChild; k; k = k.nextSibling) { if (k.nodeType === 1) walk(k, op0); else if (k.nodeType === 3) text(k, start, getComputedStyle(start), op0); } }
    else walk(start, op0);
  }
  return '<svg xmlns="http://www.w3.org/2000/svg" width="' + num(R.w) + '" height="' + num(R.h) + '" viewBox="0 0 ' + num(R.w) + " " + num(R.h) + '">' + (defs.length ? "<defs>" + defs.join("") + "</defs>" : "") + out.join("") + "</svg>";
})`;

/** Largest total size of the work folder's pictures put inside one SVG */
export const SVG_INLINE_MAX = 25 * 1024 * 1024;

/**
 * Replaces the href of pictures served from the work folder with data: URLs (read through `read`; null = leave it).
 * Pictures over the size budget keep their URL.
 */
export async function inlinePictures(svg: string, fileOf: (url: string) => string | null, read: (rel: string) => Promise<{ data: Buffer; type: string } | null>): Promise<string> {
  const re = /href="([^"]+)"/g;
  const urls = [...new Set([...svg.matchAll(re)].map((m) => m[1]!.replace(/&amp;/g, "&")))];
  const map = new Map<string, string>();
  let budget = SVG_INLINE_MAX;
  for (const url of urls) {
    const rel = fileOf(url);
    if (rel === null) continue;
    const file = await read(rel).catch(() => null);
    if (!file || file.data.length > budget) continue;
    budget -= file.data.length;
    map.set(url, `data:${file.type};base64,${file.data.toString("base64")}`);
  }
  if (!map.size) return svg;
  return svg.replace(re, (m, raw: string) => {
    const d = map.get(raw.replace(/&amp;/g, "&"));
    return d ? `href="${d}"` : m;
  });
}
