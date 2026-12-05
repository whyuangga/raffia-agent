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
export function tablesIn(target: Element | { maxRows: number }, maxRowsArg?: number): TableCandidate[] {
  const isEl = typeof (target as Element).tagName === "string";
  const maxRows = Math.max(1, Math.min(5000, (isEl ? maxRowsArg : (target as { maxRows: number }).maxRows) ?? 2000));
  const clean = (s: string | null | undefined) => (s ?? "").replace(/\s+/g, " ").trim();
  const visible = (el: Element) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const cs = getComputedStyle(el);
    return cs.display !== "none" && cs.visibility !== "hidden";
  };
  const labelOf = (el: Element): string => {
    const cap = el.querySelector("caption");
    let s = clean(cap?.textContent) || clean(el.getAttribute("aria-label"));
    if (!s) {
      // the closest heading before the block
      let p: Element | null = el;
      for (let i = 0; i < 6 && p && !s; i++) {
        let sib = p.previousElementSibling;
        for (let j = 0; j < 4 && sib && !s; j++) {
          if (/^H[1-6]$/.test(sib.tagName)) s = clean(sib.textContent);
          else s = clean(sib.querySelector("h1,h2,h3,h4")?.textContent);
          sib = sib.previousElementSibling;
        }
        p = p.parentElement;
      }
    }
    return s.slice(0, 80);
  };

  const fromTable = (table: HTMLTableElement): TableCandidate => {
    const grid: string[][] = [];
    const trs = Array.from(table.rows);
    let header = Boolean(table.tHead?.rows.length);
    for (let r = 0; r < trs.length && grid.length < maxRows + 50; r++) {
      const tr = trs[r];
      grid[r] ??= [];
      let c = 0;
      for (const cell of Array.from(tr.cells)) {
        while (grid[r][c] !== undefined) c++;
        const text = clean((cell as HTMLElement).innerText ?? cell.textContent);
        const cs = Math.max(1, Math.min(cell.colSpan || 1, 50));
        const rs = Math.max(1, Math.min(cell.rowSpan || 1, 500));
        for (let i = 0; i < rs; i++) {
          for (let j = 0; j < cs; j++) (grid[r + i] ??= [])[c + j] = j === 0 ? text : "";
        }
        c += cs;
      }
      if (r === 0 && !header && tr.cells.length && Array.from(tr.cells).every((x) => x.tagName === "TH")) header = true;
    }
    const width = Math.min(60, Math.max(0, ...grid.map((row) => row?.length ?? 0)));
    const rows = grid
      .filter((row) => row && row.some((x) => x))
      .map((row) => Array.from({ length: width }, (_, i) => row[i] ?? ""));
    return { kind: "table", rows: rows.slice(0, maxRows), header, totalRows: rows.length, label: labelOf(table) };
  };

  const fromGrid = (el: Element): TableCandidate => {
    const rowEls = Array.from(el.querySelectorAll("[role=row]")).filter((r) => r.closest("[role=table],[role=grid],[role=treegrid]") === el);
    let header = false;
    const rows = rowEls
      .map((r, i) => {
        const cells = Array.from(r.querySelectorAll("[role=cell],[role=gridcell],[role=columnheader],[role=rowheader]"));
        if (i === 0 && cells.length && cells.every((c) => c.getAttribute("role") === "columnheader")) header = true;
        return cells.map((c) => clean((c as HTMLElement).innerText ?? c.textContent));
      })
      .filter((r) => r.some((x) => x));
    const width = Math.min(60, Math.max(0, ...rows.map((r) => r.length)));
    const norm = rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? ""));
    return { kind: "grid", rows: norm.slice(0, maxRows), header, totalRows: norm.length, label: labelOf(el) };
  };

  const signature = (el: Element) => `${el.tagName}.${Array.from(el.classList).sort().slice(0, 2).join(".")}`;
  /** The dominant group of look-alike children (cards), or null */
  const listItems = (el: Element): Element[] | null => {
    const kids = Array.from(el.children).filter((k) => visible(k));
    if (kids.length < 3) return null;
    const groups = new Map<string, Element[]>();
    for (const k of kids) {
      const sig = signature(k);
      (groups.get(sig) ?? groups.set(sig, []).get(sig)!).push(k);
    }
    const best = [...groups.values()].sort((a, b) => b.length - a.length)[0];
    if (!best || best.length < 3 || best.length < kids.length * 0.6) return null;
    return best;
  };
  const linesOf = (el: Element): string[] => {
    const lines = ((el as HTMLElement).innerText ?? el.textContent ?? "")
      .split("\n")
      .map((l) => clean(l))
      .filter(Boolean);
    if (lines.length < 2) {
      // a card laid out in one line (name, price, city side by side): one column per part
      let parts: Element[] = Array.from(el.children);
      while (parts.length === 1) parts = Array.from(parts[0].children);
      const texts = parts.map((p) => clean((p as HTMLElement).innerText ?? p.textContent)).filter(Boolean);
      if (texts.length >= 2) return texts.slice(0, 20);
    }
    return lines.slice(0, 20);
  };
  const fromList = (el: Element, items: Element[]): TableCandidate => {
    const rows = items.slice(0, maxRows).map(linesOf);
    const links = items.slice(0, maxRows).map((it) => {
      const a = (it.tagName === "A" ? it : it.querySelector("a[href]")) as HTMLAnchorElement | null;
      return a?.href && /^https?:/.test(a.href) ? a.href : "";
    });
    const width = Math.max(0, ...rows.map((r) => r.length));
    return {
      kind: "list",
      rows: rows.map((r) => Array.from({ length: width }, (_, i) => r[i] ?? "")),
      header: false,
      totalRows: items.length,
      links: links.some(Boolean) ? links : undefined,
      label: labelOf(el),
    };
  };

  if (isEl) {
    const el = target as Element;
    const table = (el.tagName === "TABLE" ? el : el.closest("table")) as HTMLTableElement | null;
    if (table) return [fromTable(table)];
    const grid = el.matches("[role=table],[role=grid],[role=treegrid]") ? el : el.closest("[role=table],[role=grid],[role=treegrid]");
    if (grid) return [fromGrid(grid)];
    // a list container, or an item inside one: walk up to the first element whose children look alike
    let p: Element | null = el;
    for (let i = 0; i < 6 && p; i++, p = p.parentElement) {
      const items = listItems(p);
      if (items) return [fromList(p, items)];
    }
    return [];
  }

  const out: TableCandidate[] = [];
  for (const t of Array.from(document.querySelectorAll("table"))) {
    if (!visible(t) || t.querySelector("table")) continue; // layout tables that hold other tables
    const c = fromTable(t);
    if (c.rows.length >= 2 && (c.rows[0]?.length ?? 0) >= 2) out.push(c);
  }
  for (const g of Array.from(document.querySelectorAll("[role=table],[role=grid],[role=treegrid]"))) {
    if (g.tagName === "TABLE" || !visible(g)) continue;
    const c = fromGrid(g);
    if (c.rows.length >= 2 && (c.rows[0]?.length ?? 0) >= 2) out.push(c);
  }
  // Repeated cards: at most 3, never navigation menus, never inside a table already taken
  const lists: { el: Element; items: Element[]; score: number }[] = [];
  let scanned = 0;
  for (const el of Array.from(document.body?.querySelectorAll("*") ?? [])) {
    if (++scanned > 15000) break;
    if (el.children.length < 3 || ["TABLE", "TBODY", "THEAD", "TR", "SELECT", "svg"].includes(el.tagName)) continue;
    if (el.closest("nav,header,footer,aside,[role=navigation],[role=menu],[role=menubar],[role=tablist],table")) continue;
    const items = listItems(el);
    if (!items) continue;
    const lines = items.slice(0, 20).map((it) => linesOf(it).length);
    const avg = lines.reduce((a, b) => a + b, 0) / lines.length;
    if (avg < 2) continue;
    lists.push({ el, items, score: items.length * Math.min(avg, 6) });
  }
  lists.sort((a, b) => b.score - a.score);
  const taken: Element[] = [];
  for (const l of lists) {
    if (taken.length >= 3) break;
    if (taken.some((t) => t.contains(l.el) || l.el.contains(t))) continue;
    taken.push(l.el);
    out.push(fromList(l.el, l.items));
  }
  return out;
}

/** CSV with a UTF-8 BOM (Excel shows accents correctly), comma separated, RFC 4180 quoting. */
export function toCsv(rows: string[][]): string {
  const q = (s: string) => (/[",\r\n]/.test(s) || /^\s|\s$/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  return `\ufeff${rows.map((r) => r.map((c) => q(c ?? "")).join(",")).join("\r\n")}\r\n`;
}

/** Rows ready to save: list items get "Kolom n" headers and a Link column. */
export function tableRows(c: TableCandidate, lang?: string): string[][] {
  if (c.kind !== "list") return c.rows;
  const width = c.rows[0]?.length ?? 0;
  const en = lang === "en";
  const head = Array.from({ length: width }, (_, i) => `${en ? "Column" : "Kolom"} ${i + 1}`);
  if (c.links) head.push("Link");
  return [head, ...c.rows.map((r, i) => (c.links ? [...r, c.links[i] ?? ""] : r))];
}

/** One line per candidate for the "which table?" list. */
export function describeTable(c: TableCandidate, n: number): string {
  const width = c.rows[0]?.length ?? 0;
  const kind = c.kind === "list" ? "daftar berulang (kartu)" : "tabel";
  const sample = (c.header || c.kind === "list" ? c.rows[0] : c.rows[0])
    ?.filter(Boolean)
    .slice(0, 6)
    .map((x) => x.slice(0, 24))
    .join(" | ");
  const size = c.kind === "list" ? `${c.totalRows} item × ${width}` : `${c.totalRows} baris × ${width} kolom`;
  return `[${n}] ${kind} ${size}${c.label ? ` · “${c.label}”` : ""}${sample ? ` · ${c.header ? "kolom" : "contoh"}: ${sample}` : ""}`;
}

/** First rows as a small Markdown table for the model. */
export function previewTable(rows: string[][], max = 5): string {
  const cut = (s: string) => s.replace(/\|/g, "/").slice(0, 30);
  const shown = rows.slice(0, max + 1);
  if (!shown.length) return "";
  const width = Math.min(8, shown[0].length);
  const line = (r: string[]) => `| ${r.slice(0, width).map(cut).join(" | ")}${r.length > width ? " | …" : ""} |`;
  return [line(shown[0]), `|${" --- |".repeat(Math.min(width, shown[0].length) + (shown[0].length > width ? 1 : 0))}`, ...shown.slice(1).map(line)].join("\n");
}
