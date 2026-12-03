/**
 * Page snapshot for text-only models: numbered interactive elements ("refs").
 * Each element gets a `data-raffia-ref="N"` attribute so later actions can target it
 * with ref=N instead of guessing a CSS selector. Runs inside the page (no Node APIs).
 */
export const REF_ATTR = "data-raffia-ref";
export const refSelector = (ref) => `[${REF_ATTR}="${ref}"]`;
/** Executed with page.evaluate(collectSnapshot, max). Must stay self-contained. */
export function collectSnapshot(max) {
    const ATTR = "data-raffia-ref";
    document.querySelectorAll(`[${ATTR}]`).forEach((e) => e.removeAttribute(ATTR));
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
        ...["button", "link", "checkbox", "radio", "tab", "menuitem", "menuitemcheckbox", "option", "switch", "textbox", "combobox", "searchbox", "slider", "treeitem"].map((r) => `[role='${r}']`),
    ].join(",");
    const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const all = Array.from(document.querySelectorAll(SEL));
    const items = [];
    let omitted = 0;
    const vh = window.innerHeight;
    for (const el of all) {
        const tag = el.tagName.toLowerCase();
        const isField = tag === "input" || tag === "textarea" || tag === "select";
        // Prefer the innermost control: a clickable wrapper that contains other controls is skipped.
        if (!isField && el.querySelector(SEL))
            continue;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2)
            continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0")
            continue;
        if (el.closest("[aria-hidden='true'],[inert]"))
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
                                    : "clickable");
        const labelledBy = clean((el.getAttribute("aria-labelledby") ?? "")
            .split(/\s+/)
            .filter(Boolean)
            .map((id) => document.getElementById(id)?.innerText ?? "")
            .join(" "));
        let label = "";
        if (isField) {
            const id = el.getAttribute("id");
            const forLabel = id ? document.querySelector(`label[for="${CSS.escape(id)}"]`) : null;
            label = clean(forLabel?.innerText ?? el.closest("label")?.innerText ?? "");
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
        const ref = items.length + 1;
        el.setAttribute(ATTR, String(ref));
        items.push({ ref, role, name, extra: extra.join(" ") });
    }
    const headings = Array.from(document.querySelectorAll("h1,h2,h3"))
        .map((h) => `${h.tagName.toLowerCase()} ${clean(h.innerText).slice(0, 80)}`)
        .filter((h) => h.length > 3)
        .slice(0, 12);
    return {
        items,
        total: all.length,
        omitted,
        headings,
        scrollY: Math.round(window.scrollY),
        height: Math.round(document.documentElement.scrollHeight),
        viewport: vh,
    };
}
export function formatSnapshot(d, meta) {
    const lines = d.items.map((i) => `[${i.ref}] ${i.role}${i.name ? ` "${i.name.replace(/"/g, "'")}"` : ""}${i.extra ? ` ${i.extra}` : ""}`);
    const pos = d.height > d.viewport ? ` · scroll ${d.scrollY}/${Math.max(0, d.height - d.viewport)}px` : "";
    return [
        `# ${meta.title || "(tanpa judul)"}`,
        `${meta.url} · tab [${meta.tab}]${pos}`,
        d.headings.length ? `Judul: ${d.headings.join(" · ")}` : "",
        "",
        lines.length
            ? `Elemen interaktif (${lines.length}) — pakai ref=<nomor> untuk click / type / press:`
            : "(tidak ada elemen interaktif yang terlihat)",
        ...lines,
        d.omitted ? `… ${d.omitted} elemen lain tidak dinomori (naikkan maxSnapshotElements, atau scroll lalu snapshot lagi).` : "",
        "Ref berlaku sampai snapshot berikutnya atau halaman berubah.",
    ]
        .filter((l, i) => l !== "" || i === 3)
        .join("\n");
}
