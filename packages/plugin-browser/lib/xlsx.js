/**
 * A tiny .xlsx writer (one sheet, text and numbers, bold frozen header) — enough for tables taken from web
 * pages, without a spreadsheet dependency. An .xlsx file is a zip of a few XML files.
 */
import { deflateRawSync } from "node:zlib";
const CRC_TABLE = (() => {
    const t = new Uint32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++)
            c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c >>> 0;
    }
    return t;
})();
export function crc32(buf) {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++)
        c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
}
/** Minimal zip (deflate, UTF-8 names). */
export function zip(files) {
    const parts = [];
    const central = [];
    let offset = 0;
    // 2026-01-01 00:00 in DOS format (the date inside the zip is not important)
    const time = 0;
    const date = ((2026 - 1980) << 9) | (1 << 5) | 1;
    for (const f of files) {
        const name = Buffer.from(f.name, "utf8");
        const comp = deflateRawSync(f.data);
        const crc = crc32(f.data);
        const local = Buffer.alloc(30);
        local.writeUInt32LE(0x04034b50, 0);
        local.writeUInt16LE(20, 4);
        local.writeUInt16LE(0x0800, 6);
        local.writeUInt16LE(8, 8);
        local.writeUInt16LE(time, 10);
        local.writeUInt16LE(date, 12);
        local.writeUInt32LE(crc, 14);
        local.writeUInt32LE(comp.length, 18);
        local.writeUInt32LE(f.data.length, 22);
        local.writeUInt16LE(name.length, 26);
        local.writeUInt16LE(0, 28);
        parts.push(local, name, comp);
        const cd = Buffer.alloc(46);
        cd.writeUInt32LE(0x02014b50, 0);
        cd.writeUInt16LE(20, 4);
        cd.writeUInt16LE(20, 6);
        cd.writeUInt16LE(0x0800, 8);
        cd.writeUInt16LE(8, 10);
        cd.writeUInt16LE(time, 12);
        cd.writeUInt16LE(date, 14);
        cd.writeUInt32LE(crc, 16);
        cd.writeUInt32LE(comp.length, 20);
        cd.writeUInt32LE(f.data.length, 24);
        cd.writeUInt16LE(name.length, 28);
        cd.writeUInt32LE(offset, 42);
        central.push(cd, name);
        offset += local.length + name.length + comp.length;
    }
    const cdBuf = Buffer.concat(central);
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(files.length, 8);
    end.writeUInt16LE(files.length, 10);
    end.writeUInt32LE(cdBuf.length, 12);
    end.writeUInt32LE(offset, 16);
    return Buffer.concat([...parts, cdBuf, end]);
}
const esc = (s) => s
    // characters XML 1.0 does not allow
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g, "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
export function columnName(i) {
    let s = "";
    let n = i + 1;
    while (n > 0) {
        const m = (n - 1) % 26;
        s = String.fromCharCode(65 + m) + s;
        n = Math.floor((n - 1) / 26);
    }
    return s;
}
/**
 * A cell that is clearly a number becomes a number in Excel (so it can be summed); anything else stays text.
 * `decimalComma`: the page writes 1.250.000,50 (Indonesian) instead of 1,250,000.50. "Rp" always means that.
 * Leading zeros (phone numbers, codes) and very long digit runs (ids) stay text.
 */
export function cellNumber(raw, decimalComma = false) {
    let s = raw.trim();
    if (!s || s.length > 24)
        return null;
    let comma = decimalComma;
    const rp = /^Rp\.?\s*/i.exec(s);
    if (rp) {
        s = s.slice(rp[0].length);
        comma = true;
    }
    else if (/^(US)?\$\s*/.test(s)) {
        s = s.replace(/^(US)?\$\s*/, "");
        comma = false;
    }
    const neg = s.startsWith("-");
    if (neg)
        s = s.slice(1);
    let digits;
    if (comma) {
        if (/^\d{1,3}(\.\d{3})+(,\d+)?$/.test(s))
            digits = s.replace(/\./g, "").replace(",", ".");
        else if (/^\d+(,\d+)?$/.test(s))
            digits = s.replace(",", ".");
        else
            return null;
    }
    else {
        if (/^\d{1,3}(,\d{3})+(\.\d+)?$/.test(s))
            digits = s.replace(/,/g, "");
        else if (/^\d+(\.\d+)?$/.test(s))
            digits = s;
        else
            return null;
    }
    const int = digits.split(".")[0];
    if ((int.length > 1 && int.startsWith("0")) || int.length > 15)
        return null;
    const n = Number(digits);
    return Number.isFinite(n) ? (neg ? -n : n) : null;
}
export function sheetName(raw) {
    const s = raw.replace(/[[\]:*?/\\]/g, " ").replace(/\s+/g, " ").trim().slice(0, 31);
    return s || "Tabel";
}
/** Build the .xlsx bytes. The first row is bold and frozen when `header` is true. */
export function writeXlsx(rows, opts = {}) {
    const header = opts.header !== false && rows.length > 1;
    const width = Math.max(1, ...rows.map((r) => r.length));
    const widths = Array.from({ length: width }, (_, c) => Math.min(60, Math.max(8, ...rows.slice(0, 200).map((r) => (r[c] ?? "").length + 2))));
    const xmlRows = rows
        .map((r, i) => {
        const cells = r
            .map((v, c) => {
            const ref = `${columnName(c)}${i + 1}`;
            const text = v ?? "";
            if (!text)
                return "";
            const num = header && i === 0 ? null : cellNumber(text, opts.decimalComma);
            if (num !== null)
                return `<c r="${ref}"><v>${num}</v></c>`;
            return `<c r="${ref}" t="inlineStr"${header && i === 0 ? ' s="1"' : ""}><is><t xml:space="preserve">${esc(text)}</t></is></c>`;
        })
            .join("");
        return `<row r="${i + 1}">${cells}</row>`;
    })
        .join("");
    const ns = 'xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"';
    const views = header
        ? '<sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews>'
        : "";
    const cols = `<cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join("")}</cols>`;
    const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<worksheet ${ns}>${views}${cols}<sheetData>${xmlRows}</sheetData></worksheet>`;
    const workbook = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<workbook ${ns} xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">` +
        `<sheets><sheet name="${esc(sheetName(opts.sheet ?? "Tabel"))}" sheetId="1" r:id="rId1"/></sheets></workbook>`;
    const styles = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<styleSheet ${ns}>` +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>' +
        '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>' +
        '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>' +
        '<cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs>' +
        '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>' +
        "</styleSheet>";
    const rel = (id, type, target) => `<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${target}"/>`;
    const rels = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${body}</Relationships>`;
    const types = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        '<Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        "</Types>";
    const b = (s) => Buffer.from(s, "utf8");
    return zip([
        { name: "[Content_Types].xml", data: b(types) },
        { name: "_rels/.rels", data: b(rels(rel("rId1", "officeDocument", "xl/workbook.xml"))) },
        { name: "xl/workbook.xml", data: b(workbook) },
        { name: "xl/_rels/workbook.xml.rels", data: b(rels(rel("rId1", "worksheet", "worksheets/sheet1.xml") + rel("rId2", "styles", "styles.xml"))) },
        { name: "xl/worksheets/sheet1.xml", data: b(sheet) },
        { name: "xl/styles.xml", data: b(styles) },
    ]);
}
