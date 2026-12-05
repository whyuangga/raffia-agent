export declare function crc32(buf: Buffer): number;
/** Minimal zip (deflate, UTF-8 names). */
export declare function zip(files: {
    name: string;
    data: Buffer;
}[]): Buffer;
export declare function columnName(i: number): string;
/**
 * A cell that is clearly a number becomes a number in Excel (so it can be summed); anything else stays text.
 * `decimalComma`: the page writes 1.250.000,50 (Indonesian) instead of 1,250,000.50. "Rp" always means that.
 * Leading zeros (phone numbers, codes) and very long digit runs (ids) stay text.
 */
export declare function cellNumber(raw: string, decimalComma?: boolean): number | null;
export declare function sheetName(raw: string): string;
/** Build the .xlsx bytes. The first row is bold and frozen when `header` is true. */
export declare function writeXlsx(rows: string[][], opts?: {
    header?: boolean;
    sheet?: string;
    decimalComma?: boolean;
}): Buffer;
