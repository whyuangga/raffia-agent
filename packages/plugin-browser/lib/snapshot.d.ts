/**
 * Page snapshot for text-only models: numbered interactive elements ("refs").
 * Each element gets a `data-raffia-ref="N"` attribute so later actions can target it
 * with ref=N instead of guessing a CSS selector. Runs inside the page (no Node APIs).
 */
export interface SnapshotItem {
    ref: number;
    role: string;
    name: string;
    extra: string;
    /** Set for elements inside an embedded frame (iframe): its label, e.g. "pay.example.com" */
    frame?: string;
}
export interface SnapshotData {
    items: SnapshotItem[];
    /** Interactive candidates on the page (before the visibility filter / cap) */
    total: number;
    /** Elements beyond the cap that were not numbered */
    omitted: number;
    headings: string[];
    scrollY: number;
    height: number;
    viewport: number;
}
export declare const REF_ATTR = "data-raffia-ref";
export declare const refSelector: (ref: number) => string;
/**
 * Executed with page.evaluate / frame.evaluate. Must stay self-contained (no imports, no outer helpers).
 * Elements inside open shadow roots are included (Playwright's CSS engine finds them again by ref), and so are
 * "fake buttons": divs/spans a site made clickable (hand cursor) without using a real button or link.
 */
export declare function collectSnapshot(arg: number | {
    max: number;
    start?: number;
}): SnapshotData;
export declare function formatSnapshot(d: SnapshotData, meta: {
    title: string;
    url: string;
    tab: number;
}, opts?: {
    auto?: boolean;
}): string;
