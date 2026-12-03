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
/** Executed with page.evaluate(collectSnapshot, max). Must stay self-contained. */
export declare function collectSnapshot(max: number): SnapshotData;
export declare function formatSnapshot(d: SnapshotData, meta: {
    title: string;
    url: string;
    tab: number;
}): string;
