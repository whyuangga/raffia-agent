/**
 * Tables from web pages into a CSV / Excel file in the work folder ("ambil tabel jadi Excel").
 * `tablesIn` runs inside the page (self-contained); `toCsv` runs in Node. The .xlsx writer is in xlsx.ts.
 */
export interface TableCandidate {
    /** table = <table>, grid = ARIA table/grid, list = repeated cards (product lists, search results) */
    kind: "table" | "grid" | "list";
    rows: string[][];
    /** First row holds column names */
    header: boolean;
    /** Rows on the page (rows may be cut at maxRows) */
    totalRows: number;
    /** list: the first link of every item (same order as rows) */
    links?: string[];
    /** Caption / aria-label / nearby heading */
    label: string;
}
/**
 * Executed in the page. With an element: the table / grid / list at (or around) that element.
 * With `{ maxRows }`: every table-like block on the page, biggest first.
 */
export declare function tablesIn(target: Element | {
    maxRows: number;
}, maxRowsArg?: number): TableCandidate[];
/** CSV with a UTF-8 BOM (Excel shows accents correctly), comma separated, RFC 4180 quoting. */
export declare function toCsv(rows: string[][]): string;
/** Rows ready to save: list items get "Kolom n" headers and a Link column. */
export declare function tableRows(c: TableCandidate, lang?: string): string[][];
/** One line per candidate for the "which table?" list. */
export declare function describeTable(c: TableCandidate, n: number): string;
/** First rows as a small Markdown table for the model. */
export declare function previewTable(rows: string[][], max?: number): string;
