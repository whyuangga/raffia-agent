/**
 * Page snapshot for text-only models: numbered interactive elements ("refs").
 * Each element gets a `data-raffia-ref="N"` attribute so later actions can target it
 * with ref=N instead of guessing a CSS selector. Runs inside the page (no Node APIs).
 */
export const REF_ATTR = "data-raffia-ref";
export const refSelector = (ref) => `[${REF_ATTR}="${ref}"]`;
/**
 * Executed with page.evaluate / frame.evaluate. Must stay self-contained (no imports, no outer helpers).
 * Elements inside open shadow roots are included (Playwright's CSS engine finds them again by ref), and so are
 * "fake buttons": divs/spans a site made clickable (hand cursor) without using a real button or link.
 */
export function collectSnapshot(arg) {
    const max = typeof arg === "number" ? arg : arg.max;
    const start = typeof arg === "number" ? 1 : Math.max(1, arg.start ?? 1);
    const ATTR = "data-raffia-ref";
    const SEL = [
        "a[href]",
        "button",
        "input:not([type=hidden])",
        "textarea",
        "select",
        "summary",
        "[contenteditable='']",
        "[contenteditable='true']",
        "[onclick]",
        "[draggable='true']",
        "[ondrop]",
        "[aria-dropeffect]:not([aria-dropeffect='none'])",
        "[class*='dropzone' i]",
        "[class*='drop-zone' i]",
        ...["button", "link", "checkbox", "radio", "tab", "menuitem", "menuitemcheckbox", "option", "switch", "textbox", "combobox", "searchbox", "slider", "treeitem"].map((r) => `[role='${r}']`),
    ].join(",");
    // Drag & drop: things that can be dragged, and the boxes they can be dropped on (kept even when they hold controls)
    const DND = "[draggable='true'],[ondrop],[aria-dropeffect]:not([aria-dropeffect='none']),[class*='dropzone' i],[class*='drop-zone' i]";
    const DROP = "[ondrop],[aria-dropeffect]:not([aria-dropeffect='none']),[class*='dropzone' i],[class*='drop-zone' i]";
    const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    // Every element in document order, shadow roots included (open ones; closed ones are invisible to pages too).
    const LIMIT = 20000;
    const all = [];
    const walk = (root) => {
        for (const el of Array.from(root.querySelectorAll("*"))) {
            if (all.length >= LIMIT)
                return;
            el.removeAttribute(ATTR);
            all.push(el);
            const sr = el.shadowRoot;
            if (sr)
                walk(sr);
        }
    };
    document.querySelectorAll(`[${ATTR}]`).forEach((e) => e.removeAttribute(ATTR));
    walk(document);
    const containsControl = (el) => {
        if (el.querySelector(SEL))
            return true;
        const sr = el.shadowRoot;
        return Boolean(sr && sr.querySelector(SEL));
    };
    const pointer = (el) => Boolean(el && el instanceof HTMLElement && getComputedStyle(el).cursor === "pointer");
    const parentOf = (el) => el.parentElement ?? (el.getRootNode().host || null);
    let scannedPointer = 0;
    const items = [];
    let omitted = 0;
    let total = 0;
    const vh = window.innerHeight;
    for (const node of all) {
        if (!(node instanceof HTMLElement))
            continue;
        const el = node;
        const tag = el.tagName.toLowerCase();
        const real = el.matches(SEL);
        // A "fake button": the hand cursor starts here (its parent has none), it holds no real control and shows something
        let fake = false;
        if (!real && scannedPointer < 8000 && !["html", "body", "label", "img", "svg", "path", "option"].includes(tag)) {
            scannedPointer++;
            fake = pointer(el) && !pointer(parentOf(el)) && !containsControl(el);
        }
        if (!real && !fake)
            continue;
        total++;
        const isField = tag === "input" || tag === "textarea" || tag === "select";
        // Prefer the innermost control: a clickable wrapper that contains other controls is skipped.
        const dnd = real && el.matches(DND);
        if (real && !isField && !dnd && containsControl(el))
            continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2)
            continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0")
            continue;
        if (el.closest("[aria-hidden='true'],[inert]"))
            continue;
        if (fake && !clean(el.innerText) && !el.getAttribute("aria-label") && !el.getAttribute("title") && !el.querySelector("img[alt],svg"))
            continue;
        if (items.length >= max) {
            omitted++;
            continue;
        }
        const type = (el.getAttribute("type") ?? "").toLowerCase();
        const role = el.getAttribute("role") ||
            (tag === "a"
                ? "link"
                : tag === "button" || tag === "summary"
                    ? "button"
                    : tag === "select"
                        ? "combobox"
                        : tag === "textarea"
                            ? "textbox"
                            : tag === "input"
                                ? ["checkbox", "radio", "range"].includes(type)
                                    ? type === "range"
                                        ? "slider"
                                        : type
                                    : ["submit", "button", "reset", "image"].includes(type)
                                        ? "button"
                                        : type === "search"
                                            ? "searchbox"
                                            : "textbox"
                                : el.isContentEditable
                                    ? "textbox"
                                    : "item");
        const root = el.getRootNode();
        const byId = (id) => (root.getElementById ? root.getElementById(id) : null) ?? document.getElementById(id);
        const labelledBy = clean((el.getAttribute("aria-labelledby") ?? "")
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => byId(id)?.innerText ?? "")
            .join(" "));
        let label = "";
        if (isField) {
            const id = el.getAttribute("id");
            const forLabel = id ? root.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
            const lab = forLabel ?? el.closest("label");
            label = clean(lab?.innerText ?? "");
            // A dropdown / text area inside its own label: its options or text are not part of the name
            const own = el.tagName === "SELECT" || el.tagName === "TEXTAREA" ? clean(el.innerText) : "";
            if (own && lab?.contains(el) && label.endsWith(own))
                label = clean(label.slice(0, label.length - own.length));
        }
        const input = el;
        let name = clean(el.getAttribute("aria-label")) ||
            labelledBy ||
            label ||
            (isField ? clean(el.getAttribute("placeholder")) : "") ||
            (["submit", "button", "reset"].includes(type) ? clean(input.value) : "") ||
            (!isField ? clean(el.innerText) : "") ||
            clean(el.getAttribute("title")) ||
            clean(el.querySelector("img[alt]")?.getAttribute("alt")) ||
            clean(el.getAttribute("name"));
        if (name.length > 80)
            name = `${name.slice(0, 77)}…`;
        const extra = [];
        // Not a real button/link/field (a div with a click handler or a hand cursor): still clickable
        if (fake || (role === "item" && !dnd))
            extra.push("(bisa diklik)");
        // Opens a menu / list (often only on hover): hover or click it, then look again
        const popup = (el.getAttribute("aria-haspopup") ?? "").toLowerCase();
        if (popup && popup !== "false")
            extra.push("(menu)");
        if (el.getAttribute("draggable") === "true")
            extra.push("(bisa diseret)");
        if (el.matches(DROP))
            extra.push("(tempat taruh)");
        if (tag === "input" && type && !["text", "checkbox", "radio", "submit", "button", "reset", "image", "search"].includes(type))
            extra.push(type);
        if ((tag === "input" || tag === "textarea") && input.value && type !== "password" && !["submit", "button", "reset", "checkbox", "radio"].includes(type)) {
            extra.push(`value="${clean(input.value).slice(0, 40)}"`);
        }
        if (tag === "select") {
            const sel = el;
            extra.push(`dipilih="${clean(sel.selectedOptions[0]?.text).slice(0, 40)}"`);
            const opts = Array.from(sel.options).slice(0, 8).map((o) => clean(o.text)).filter(Boolean);
            if (opts.length)
                extra.push(`opsi: ${opts.join(" | ")}${sel.options.length > 8 ? " | …" : ""}`);
        }
        if (input.checked || el.getAttribute("aria-checked") === "true")
            extra.push("checked");
        if (el.getAttribute("aria-expanded") === "true")
            extra.push("expanded");
        if (el.getAttribute("aria-selected") === "true")
            extra.push("selected");
        if (el.disabled || el.getAttribute("aria-disabled") === "true")
            extra.push("disabled");
        if (tag === "a") {
            const href = el.href;
            if (href && !href.startsWith("javascript:"))
                extra.push(`→ ${href.length > 100 ? `${href.slice(0, 97)}…` : href}`);
        }
        if (r.bottom < 0 || r.top > vh)
            extra.push("(di luar layar)");
        const ref = start + items.length;
        el.setAttribute(ATTR, String(ref));
        items.push({ ref, role, name, extra: extra.join(" ") });
    }
    const headings = Array.from(document.querySelectorAll("h1,h2,h3"))
        .map((h) => `${h.tagName.toLowerCase()} ${clean(h.innerText).slice(0, 80)}`)
        .filter((h) => h.length > 3)
        .slice(0, 12);
    return {
        items,
        total,
        omitted,
        headings,
        scrollY: Math.round(window.scrollY),
        height: Math.round(document.documentElement.scrollHeight),
        viewport: vh,
    };
}
export function formatSnapshot(d, meta, opts = {}) {
    const lines = [];
    let frame;
    if (d.items.some((i) => i.frame) && !d.items[0]?.frame)
        lines.push("— halaman utama —");
    for (const i of d.items) {
        if (i.frame !== frame) {
            frame = i.frame;
            lines.push(frame ? `— di dalam kotak (iframe) ${frame} —` : "— halaman utama (lanjutan) —");
        }
        lines.push(`[${i.ref}] ${i.role}${i.name ? ` "${i.name.replace(/"/g, "'")}"` : ""}${i.extra ? ` ${i.extra}` : ""}`);
    }
    const count = d.items.length;
    const pos = d.height > d.viewport ? ` · scroll ${d.scrollY}/${Math.max(0, d.height - d.viewport)}px` : "";
    return [
        `# ${meta.title || "(tanpa judul)"}`,
        `${meta.url} · tab [${meta.tab}]${pos}`,
        d.headings.length ? `Judul: ${d.headings.join(" · ")}` : "",
        "",
        count
            ? `Elemen interaktif (${count}) — pakai ref=<nomor> untuk click / type / press:`
            : "(tidak ada elemen interaktif yang terlihat)",
        ...lines,
        d.omitted
            ? opts.auto
                ? `… ${d.omitted} elemen lain tidak dinomori (jalankan snapshot untuk daftar lengkap).`
                : `… ${d.omitted} elemen lain tidak dinomori (naikkan maxSnapshotElements, atau scroll lalu snapshot lagi).`
            : "",
        "Ref berlaku sampai snapshot berikutnya atau halaman berubah.",
    ]
        .filter((l, i) => l !== "" || i === 3)
        .join("\n");
}
