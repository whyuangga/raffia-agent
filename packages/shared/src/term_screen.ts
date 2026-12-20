/**
 * A small terminal screen for Raffia's built-in terminal (right panel → Terminal).
 *
 * Not a full terminal emulator: it keeps the output as a scrollback of lines and understands what shells and
 * command-line tools usually print — colours (SGR), carriage return / backspace (progress bars, spinners),
 * erasing a line or the screen (`clear`), simple cursor moves, and the window title (OSC 0/2). Full-screen
 * programs (vim, htop) are not supported. The agent uses the same parser to give the AI the plain text.
 */

/** Text style of a run of characters; colours are 0–255 (xterm palette) or "#rrggbb" */
export interface TermStyle {
  fg?: number | string;
  bg?: number | string;
  bold?: boolean;
  dim?: boolean;
  italic?: boolean;
  underline?: boolean;
  inverse?: boolean;
}

/** A run of characters with one style */
export interface TermSpan {
  text: string;
  style: TermStyle | null;
}

interface Line {
  text: string;
  /** Style id per character (0 = plain) */
  st: number[];
}

const MAX_COLS = 4000;

export class TermScreen {
  private lines: Line[] = [{ text: "", st: [] }];
  private row = 0;
  private col = 0;
  private style: TermStyle = {};
  private styleId = 0;
  private styles: TermStyle[] = [{}];
  private styleIds = new Map<string, number>([["{}", 0]]);
  /** An escape sequence cut in half by the end of a chunk */
  private pending = "";
  /** Changes on every write (lets a view skip re-rendering) */
  version = 0;
  /** Window title the program set (OSC 0/2) */
  title = "";

  constructor(
    private readonly maxLines = 3000,
    /** Visible height, for absolute cursor moves */
    public rows = 24
  ) {}

  write(data: string): void {
    if (!data) return;
    this.version++;
    const s = this.pending + data;
    this.pending = "";
    let i = 0;
    const n = s.length;
    let plain = "";
    const flush = () => {
      if (plain) {
        this.put(plain);
        plain = "";
      }
    };
    while (i < n) {
      const ch = s[i];
      const code = ch.charCodeAt(0);
      if (code >= 0x20 && code !== 0x7f) {
        plain += ch;
        i++;
        continue;
      }
      flush();
      if (ch === "\n") {
        this.newline();
        i++;
      } else if (ch === "\r") {
        this.col = 0;
        i++;
      } else if (ch === "\b") {
        if (this.col > 0) this.col--;
        i++;
      } else if (ch === "\t") {
        this.put(" ".repeat(8 - (this.col % 8)));
        i++;
      } else if (ch === "\x1b") {
        const used = this.escape(s, i);
        if (used < 0) {
          // Incomplete: wait for the rest (but never hold a broken sequence forever)
          const rest = s.slice(i);
          if (rest.length < 256) this.pending = rest;
          break;
        }
        i += used;
      } else {
        i++; // other control characters (bell, …)
      }
    }
    flush();
  }

  /** Erase everything (the `clear` command, Ctrl+L) */
  clear(): void {
    this.lines = [{ text: "", st: [] }];
    this.row = 0;
    this.col = 0;
    this.version++;
  }

  /** Lines as styled spans (the view renders these); `last` = only the last N lines */
  spans(last?: number): TermSpan[][] {
    const from = last ? Math.max(0, this.lines.length - last) : 0;
    const out: TermSpan[][] = [];
    for (let r = from; r < this.lines.length; r++) {
      const line = this.lines[r];
      const row: TermSpan[] = [];
      let start = 0;
      for (let c = 1; c <= line.text.length; c++) {
        if (c === line.text.length || (line.st[c] ?? 0) !== (line.st[start] ?? 0)) {
          const id = line.st[start] ?? 0;
          row.push({ text: line.text.slice(start, c), style: id ? this.styles[id] : null });
          start = c;
        }
      }
      out.push(row);
    }
    return out;
  }

  /** Plain text of the last `maxLines` lines (trailing spaces and empty lines at the end removed) */
  text(maxLines?: number): string {
    const all = this.lines.map((l) => l.text.replace(/\s+$/, ""));
    while (all.length && !all[all.length - 1]) all.pop();
    return (maxLines ? all.slice(-maxLines) : all).join("\n");
  }

  get lineCount(): number {
    return this.lines.length;
  }

  /** Cursor position (row = index into all lines) */
  get cursor(): { row: number; col: number } {
    return { row: this.row, col: this.col };
  }

  // ------------------------------------------------------------------------------------------------

  private line(): Line {
    while (this.lines.length <= this.row) this.lines.push({ text: "", st: [] });
    return this.lines[this.row];
  }

  private put(text: string) {
    const line = this.line();
    if (this.col > MAX_COLS) return;
    if (this.col > line.text.length) {
      const pad = this.col - line.text.length;
      line.text += " ".repeat(pad);
      for (let k = 0; k < pad; k++) line.st.push(0);
    }
    const end = this.col + text.length;
    line.text = line.text.slice(0, this.col) + text + line.text.slice(end);
    for (let k = 0; k < text.length; k++) line.st[this.col + k] = this.styleId;
    this.col = end;
  }

  private newline() {
    this.row++;
    this.col = 0;
    this.line();
    this.trim();
  }

  private trim() {
    const extra = this.lines.length - this.maxLines;
    if (extra > 0) {
      this.lines.splice(0, extra);
      this.row = Math.max(0, this.row - extra);
    }
  }

  /** Row of the top of the visible screen (absolute cursor moves count from here) */
  private top(): number {
    return Math.max(0, this.lines.length - this.rows);
  }

  /** Handles the escape sequence at s[i] (an ESC); returns its length, or -1 when it is not complete yet */
  private escape(s: string, i: number): number {
    if (i + 1 >= s.length) return -1;
    const kind = s[i + 1];
    if (kind === "[") {
      let j = i + 2;
      while (j < s.length) {
        const c = s.charCodeAt(j);
        if (c >= 0x40 && c <= 0x7e) break;
        j++;
      }
      if (j >= s.length) return -1;
      this.csi(s.slice(i + 2, j), s[j]);
      return j - i + 1;
    }
    if (kind === "]") {
      // OSC … BEL or ESC \
      let j = i + 2;
      while (j < s.length) {
        if (s[j] === "\x07") {
          this.osc(s.slice(i + 2, j));
          return j - i + 1;
        }
        if (s[j] === "\x1b") {
          if (j + 1 >= s.length) return -1;
          if (s[j + 1] === "\\") {
            this.osc(s.slice(i + 2, j));
            return j - i + 2;
          }
        }
        j++;
      }
      return -1;
    }
    if (kind === "(" || kind === ")" || kind === "*" || kind === "+" || kind === "#") return i + 2 < s.length ? 3 : -1;
    if (kind === "c") {
      this.clear();
      return 2;
    }
    if (kind === "M") {
      // reverse index: one line up
      if (this.row > 0) this.row--;
      return 2;
    }
    return 2; // ESC =, ESC >, ESC 7/8, …
  }

  private osc(body: string) {
    const semi = body.indexOf(";");
    const id = semi < 0 ? body : body.slice(0, semi);
    if ((id === "0" || id === "2") && semi >= 0) this.title = body.slice(semi + 1).slice(0, 200);
  }

  private csi(params: string, final: string) {
    // Private modes (?2004h, ?25l, ?1049h …) and other intermediates: ignored
    if (params.startsWith("?") || params.startsWith(">") || params.startsWith("=")) return;
    const nums = params.split(";").map((p) => (p === "" ? NaN : Number(p)));
    const n = (k: number, d = 1) => (Number.isFinite(nums[k]) && nums[k] > 0 ? nums[k] : d);
    switch (final) {
      case "m":
        this.sgr(nums);
        break;
      case "K": {
        const line = this.line();
        const mode = Number.isFinite(nums[0]) ? nums[0] : 0;
        if (mode === 0) {
          line.text = line.text.slice(0, this.col);
          line.st.length = Math.min(line.st.length, this.col);
        } else if (mode === 1) {
          const len = Math.min(this.col + 1, line.text.length);
          line.text = " ".repeat(len) + line.text.slice(len);
          for (let k = 0; k < len; k++) line.st[k] = 0;
        } else {
          line.text = "";
          line.st = [];
        }
        break;
      }
      case "J": {
        const mode = Number.isFinite(nums[0]) ? nums[0] : 0;
        if (mode === 2 || mode === 3) {
          this.clear();
        } else if (mode === 0) {
          const line = this.line();
          line.text = line.text.slice(0, this.col);
          line.st.length = Math.min(line.st.length, this.col);
          this.lines.length = this.row + 1;
        }
        break;
      }
      case "A":
        this.row = Math.max(this.top(), this.row - n(0));
        break;
      case "B":
        this.row += n(0);
        this.line();
        this.trim();
        break;
      case "C":
        this.col = Math.min(MAX_COLS, this.col + n(0));
        break;
      case "D":
        this.col = Math.max(0, this.col - n(0));
        break;
      case "E":
        this.row += n(0);
        this.col = 0;
        this.line();
        this.trim();
        break;
      case "F":
        this.row = Math.max(this.top(), this.row - n(0));
        this.col = 0;
        break;
      case "G":
        this.col = Math.min(MAX_COLS, n(0) - 1);
        break;
      case "H":
      case "f":
        this.row = this.top() + n(0) - 1;
        this.col = Math.min(MAX_COLS, n(1) - 1);
        this.line();
        this.trim();
        break;
      case "P": {
        // delete characters
        const line = this.line();
        line.text = line.text.slice(0, this.col) + line.text.slice(this.col + n(0));
        line.st.splice(this.col, n(0));
        break;
      }
      case "X": {
        // erase characters
        const line = this.line();
        const end = Math.min(line.text.length, this.col + n(0));
        if (end > this.col) {
          line.text = line.text.slice(0, this.col) + " ".repeat(end - this.col) + line.text.slice(end);
          for (let k = this.col; k < end; k++) line.st[k] = 0;
        }
        break;
      }
      case "@": {
        // insert blanks
        const line = this.line();
        if (this.col < line.text.length) {
          const k = n(0);
          line.text = line.text.slice(0, this.col) + " ".repeat(k) + line.text.slice(this.col);
          line.st.splice(this.col, 0, ...new Array<number>(k).fill(0));
        }
        break;
      }
      default:
        break;
    }
  }

  private sgr(nums: number[]) {
    if (nums.length === 0 || (nums.length === 1 && !Number.isFinite(nums[0]))) nums = [0];
    const st: TermStyle = { ...this.style };
    for (let k = 0; k < nums.length; k++) {
      const p = Number.isFinite(nums[k]) ? nums[k] : 0;
      if (p === 0) {
        for (const key of Object.keys(st)) delete st[key as keyof TermStyle];
      } else if (p === 1) st.bold = true;
      else if (p === 2) st.dim = true;
      else if (p === 3) st.italic = true;
      else if (p === 4) st.underline = true;
      else if (p === 7) st.inverse = true;
      else if (p === 22) {
        delete st.bold;
        delete st.dim;
      } else if (p === 23) delete st.italic;
      else if (p === 24) delete st.underline;
      else if (p === 27) delete st.inverse;
      else if (p >= 30 && p <= 37) st.fg = p - 30;
      else if (p >= 90 && p <= 97) st.fg = p - 90 + 8;
      else if (p === 39) delete st.fg;
      else if (p >= 40 && p <= 47) st.bg = p - 40;
      else if (p >= 100 && p <= 107) st.bg = p - 100 + 8;
      else if (p === 49) delete st.bg;
      else if (p === 38 || p === 48) {
        const key = p === 38 ? "fg" : "bg";
        if (nums[k + 1] === 5 && Number.isFinite(nums[k + 2])) {
          st[key] = Math.max(0, Math.min(255, nums[k + 2]));
          k += 2;
        } else if (nums[k + 1] === 2 && nums.length > k + 4) {
          const hex = (v: number) => Math.max(0, Math.min(255, v || 0)).toString(16).padStart(2, "0");
          st[key] = `#${hex(nums[k + 2])}${hex(nums[k + 3])}${hex(nums[k + 4])}`;
          k += 4;
        }
      }
    }
    this.style = st;
    const json = JSON.stringify(st);
    let id = this.styleIds.get(json);
    if (id === undefined) {
      // A program cycling through endless colours: start the table over instead of growing it
      if (this.styles.length > 2000) {
        this.styles = [{}];
        this.styleIds = new Map([["{}", 0]]);
        for (const l of this.lines) l.st = l.st.map(() => 0);
      }
      id = this.styles.length;
      this.styles.push(st);
      this.styleIds.set(json, id);
    }
    this.styleId = id;
  }
}

/** Plain text of raw terminal output (colours and control sequences removed, overwritten text resolved) */
export function terminalText(raw: string, maxLines?: number): string {
  const s = new TermScreen(Math.max(maxLines ?? 0, 3000));
  s.write(raw);
  return s.text(maxLines);
}
