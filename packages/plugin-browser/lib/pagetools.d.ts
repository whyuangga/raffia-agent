/**
 * Small in-page helpers (each runs inside the page with evaluate, so each must stay self-contained):
 * closing cookie banners and reading the main part of a page.
 */
/**
 * Close a cookie / consent banner: prefer "reject" / "only necessary", else "accept" / "OK".
 * Only looks inside fixed or sticky boxes that talk about cookies, so ordinary page buttons are never clicked.
 * Returns the label of the button it clicked, or null.
 */
export declare function dismissCookieBanner(): string | null;
/**
 * The page's main text: the <main> / [role=main] / <article> block when it holds most of the content,
 * else the whole page (when the main part is nearly empty — menus-only sites, app shells).
 */
export declare function readMainText(): {
    text: string;
    main: boolean;
};
