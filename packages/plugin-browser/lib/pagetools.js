/**
 * Small in-page helpers (each runs inside the page with evaluate, so each must stay self-contained):
 * closing cookie banners and reading the main part of a page.
 */
/**
 * Close a cookie / consent banner: prefer "reject" / "only necessary", else "accept" / "OK".
 * Only looks inside fixed or sticky boxes that talk about cookies, so ordinary page buttons are never clicked.
 * Returns the label of the button it clicked, or null.
 */
export function dismissCookieBanner() {
    const clean = (s) => (s ?? "").replace(/\s+/g, " ").trim();
    const shown = (el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2)
            return false;
        const cs = getComputedStyle(el);
        return cs.display !== "none" && cs.visibility !== "hidden" && cs.opacity !== "0";
    };
    const KNOWN_REJECT = [
        "#onetrust-reject-all-handler",
        "#CybotCookiebotDialogBodyButtonDecline",
        "#didomi-notice-disagree-button",
        "[data-testid=uc-deny-all-button]",
        ".cc-deny",
        ".fc-cta-do-not-consent",
    ];
    const KNOWN_ACCEPT = [
        "#onetrust-accept-btn-handler",
        "#CybotCookiebotDialogBodyLevelButtonLevelOptinAllowAll",
        "#didomi-notice-agree-button",
        "[data-testid=uc-accept-all-button]",
        ".cc-allow",
        ".cc-dismiss",
        ".fc-cta-consent",
    ];
    for (const sel of [...KNOWN_REJECT, ...KNOWN_ACCEPT]) {
        const el = document.querySelector(sel);
        if (el && shown(el)) {
            const label = clean(el.innerText) || sel;
            el.click();
            return label;
        }
    }
    const REJECT = /^(tolak( semua)?|reject( all)?( cookies)?|decline( all)?|deny( all)?|refuse( all)?|only (necessary|essential|required)( cookies)?|necessary only|essential only|use necessary cookies only|hanya (yang )?(perlu|penting|wajib|diperlukan)|tidak setuju|jangan izinkan)$/i;
    const ACCEPT = /^(terima( semua)?|accept( all)?( cookies)?|allow( all)?( cookies)?|izinkan( semua)?|setuju|saya setuju|i agree|agree|got it|ok(e|ay)?|mengerti|saya mengerti|paham|understood|continue|lanjutkan)[.!]?$/i;
    const COOKIE = /cookie|kuki|consent|persetujuan|gdpr|privasi data/i;
    const boxes = [];
    for (const el of Array.from(document.querySelectorAll("body *"))) {
        if (boxes.length > 30)
            break;
        const pos = getComputedStyle(el).position;
        if (pos !== "fixed" && pos !== "sticky")
            continue;
        if (!shown(el))
            continue;
        const text = clean(el.innerText);
        if (text.length < 20 || text.length > 3000 || !COOKIE.test(text + " " + el.id + " " + el.className))
            continue;
        boxes.push(el);
    }
    for (const want of [REJECT, ACCEPT]) {
        for (const box of boxes) {
            const buttons = Array.from(box.querySelectorAll("button, a, [role=button], input[type=button], input[type=submit]"));
            const hit = buttons.find((b) => shown(b) && want.test(clean(b.innerText || b.value || b.getAttribute("aria-label"))));
            if (hit) {
                const label = clean(hit.innerText || hit.value || hit.getAttribute("aria-label"));
                hit.click();
                return label;
            }
        }
    }
    return null;
}
/**
 * The page's main text: the <main> / [role=main] / <article> block when it holds most of the content,
 * else the whole page (when the main part is nearly empty — menus-only sites, app shells).
 */
export function readMainText() {
    const body = document.body?.innerText ?? "";
    const blocks = Array.from(document.querySelectorAll("main, [role=main], article"));
    let best = "";
    for (const b of blocks) {
        const t = b.innerText ?? "";
        if (t.length > best.length)
            best = t;
    }
    const strip = (s) => s.replace(/\s+/g, " ").trim().length;
    const mainLen = strip(best);
    const bodyLen = strip(body);
    if (mainLen >= 300 && mainLen >= bodyLen * 0.25 && mainLen < bodyLen)
        return { text: best, main: true };
    return { text: body, main: false };
}
