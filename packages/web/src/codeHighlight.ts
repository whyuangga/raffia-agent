/**
 * Lightweight syntax highlighter & search-hit marker for the built-in code editor (#23).
 * Loaded lazily only when a user opens the editor in the right panel (~1.8 KB gzip).
 */

export type CodeLang = "code" | "markup" | "css" | "json" | "shell" | "python" | "sql" | "markdown" | "plain";

export function detectCodeLang(filePath: string): CodeLang {
  const lower = filePath.toLowerCase();
  if (/\.(html?|xml|svg|vue|svelte)$/.test(lower)) return "markup";
  if (/\.(css|scss|less)$/.test(lower)) return "css";
  if (/\.(json|jsonc|webmanifest)$/.test(lower)) return "json";
  if (/\.(py|pyi|toml|ya?ml|ini|conf)$/.test(lower)) return "python";
  if (/\.(sh|bash|zsh|ps1|env\..*)$/.test(lower) || /(?:^|\/)dockerfile$/i.test(lower)) return "shell";
  if (/\.sql$/.test(lower)) return "sql";
  if (/\.(md|mdx)$/.test(lower)) return "markdown";
  if (/\.(ts|tsx|js|jsx|mjs|cjs|go|rs|java|kt|kts|c|cpp|cc|h|hpp|cs|php|rb|swift|dart|scala)$/.test(lower)) return "code";
  return "plain";
}

function esc(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

const CODE_KW = new Set([
  "import", "export", "from", "default", "const", "let", "var", "function", "return", "if", "else", "for", "while",
  "do", "switch", "case", "break", "continue", "try", "catch", "finally", "throw", "new", "class", "extends",
  "implements", "interface", "type", "enum", "async", "await", "yield", "typeof", "instanceof", "in", "of", "void",
  "true", "false", "null", "undefined", "this", "super", "static", "public", "private", "protected", "readonly",
  "fn", "pub", "mut", "impl", "struct", "trait", "match", "use", "mod", "crate", "func", "package", "defer", "go",
  "chan", "select", "def", "elif", "lambda", "with", "as", "pass", "raise", "None", "True", "False", "and", "or", "not",
]);

const SQL_KW = new Set([
  "SELECT", "FROM", "WHERE", "INSERT", "INTO", "VALUES", "UPDATE", "SET", "DELETE", "CREATE", "ALTER", "DROP",
  "TABLE", "INDEX", "VIEW", "JOIN", "LEFT", "RIGHT", "INNER", "OUTER", "ON", "GROUP", "BY", "ORDER", "HAVING",
  "LIMIT", "OFFSET", "AS", "AND", "OR", "NOT", "NULL", "IS", "IN", "EXISTS", "DISTINCT", "PRIMARY", "KEY", "FOREIGN",
]);

const CODE_TOKEN =
  /(\/\/[^\n]*|\/\*[\s\S]*?\*\/)|(`(?:\\[\s\S]|[^\\`])*`|"(?:\\[\s\S]|[^\\"\n])*"|'(?:\\[\s\S]|[^\\'\n])*')|\b(0x[0-9a-fA-F]+|\d+(?:\.\d+)?)\b|\b([A-Za-z_$][\w$]*)\b/g;

const PY_TOKEN =
  /(#[^\n]*)|("""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\[\s\S]|[^\\"\n])*"|'(?:\\[\s\S]|[^\\'\n])*')|\b(\d+(?:\.\d+)?)\b|\b([A-Za-z_]\w*)\b/g;

const MARKUP_TOKEN = /(<!--[\s\S]*?-->)|(<\/?[A-Za-z][\w:-]*)|(\s+[A-Za-z_:][\w:.-]*)(?=\s*=)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')/g;

const CSS_TOKEN = /(\/\*[\s\S]*?\*\/)|("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*')|(#[0-9a-fA-F]{3,8}\b|\b\d+(?:\.\d+)?(?:px|rem|em|vh|vw|%|s|ms)?\b)|([.#]?[a-zA-Z_-][\w-]*)(?=\s*[:{])/g;

const JSON_TOKEN = /("(?:\\.|[^"\\\n])*")(\s*:)?|\b(true|false|null)\b|(-?\b\d+(?:\.\d+)?(?:[eE][+-]?\d+)?\b)/g;

const MAX_HIGHLIGHT_CHARS = 80_000;

export function highlightCode(text: string, lang: CodeLang): string {
  if (!text) return "";
  if (lang === "plain" || text.length > MAX_HIGHLIGHT_CHARS) return esc(text);

  if (lang === "markdown") {
    return text
      .split("\n")
      .map((line) => {
        if (/^#{1,6}\s/.test(line)) return `<span class="tok-kw">${esc(line)}</span>`;
        if (/^```/.test(line)) return `<span class="tok-cm">${esc(line)}</span>`;
        if (/^\s*[-*+>]\s/.test(line)) return `<span class="tok-ty">${esc(line.slice(0, 2))}</span>${esc(line.slice(2))}`;
        return esc(line).replace(/(`[^`]+`)/g, '<span class="tok-st">$1</span>');
      })
      .join("\n");
  }

  let re: RegExp;
  if (lang === "markup") re = MARKUP_TOKEN;
  else if (lang === "css") re = CSS_TOKEN;
  else if (lang === "json") re = JSON_TOKEN;
  else if (lang === "python" || lang === "shell") re = PY_TOKEN;
  else re = CODE_TOKEN;

  re.lastIndex = 0;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    if (m.index > last) out += esc(text.slice(last, m.index));
    const full = m[0];
    let cls = "";
    if (lang === "markup") {
      if (m[1]) cls = "tok-cm";
      else if (m[2]) cls = "tok-kw";
      else if (m[3]) cls = "tok-ty";
      else if (m[4]) cls = "tok-st";
    } else if (lang === "css") {
      if (m[1]) cls = "tok-cm";
      else if (m[2]) cls = "tok-st";
      else if (m[3]) cls = "tok-nm";
      else if (m[4]) cls = "tok-ty";
    } else if (lang === "json") {
      if (m[1]) cls = m[2] ? "tok-ty" : "tok-st";
      else if (m[3]) cls = "tok-kw";
      else if (m[4]) cls = "tok-nm";
      if (m[1] && m[2]) {
        out += `<span class="tok-ty">${esc(m[1])}</span>${esc(m[2])}`;
        last = m.index + full.length;
        continue;
      }
    } else {
      if (m[1]) cls = "tok-cm";
      else if (m[2]) cls = "tok-st";
      else if (m[3]) cls = "tok-nm";
      else if (m[4]) {
        if (lang === "sql" ? SQL_KW.has(m[4].toUpperCase()) : CODE_KW.has(m[4])) cls = "tok-kw";
        else if (/^[A-Z][\w]*$/.test(m[4])) cls = "tok-ty";
      }
    }
    out += cls ? `<span class="${cls}">${esc(full)}</span>` : esc(full);
    last = m.index + full.length;
  }
  if (last < text.length) out += esc(text.slice(last));
  return out;
}

/** Case-insensitive match offsets for Find & Replace (#23) */
export function findMatchRanges(text: string, query: string): { start: number; end: number }[] {
  if (!query) return [];
  const hay = text.toLowerCase();
  const needle = query.toLowerCase();
  const out: { start: number; end: number }[] = [];
  let pos = 0;
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos);
    if (idx === -1) break;
    out.push({ start: idx, end: idx + needle.length });
    pos = idx + Math.max(1, needle.length);
    if (out.length >= 2000) break;
  }
  return out;
}

/** Renders search highlights when Find is open */
export function highlightSearchLayer(text: string, ranges: readonly { start: number; end: number }[], activeIndex: number): string {
  if (!ranges.length) return esc(text);
  let out = "";
  let last = 0;
  ranges.forEach((r, i) => {
    if (r.start > last) out += esc(text.slice(last, r.start));
    const cls = i === activeIndex ? "ce-hit active" : "ce-hit";
    out += `<mark class="${cls}">${esc(text.slice(r.start, r.end))}</mark>`;
    last = r.end;
  });
  if (last < text.length) out += esc(text.slice(last));
  return out;
}
