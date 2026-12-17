/**
 * Kanvas stage 6b: preview-only markers for existing React projects. Every lowercase JSX tag (<div, <h1, …) gets
 * data-raffia-src="file:line:col", so a click in the preview leads to the right line. Runs inside the project's own
 * Vite (written to .raffia/markers.mjs from this function's source), so it must stay self-contained: no imports,
 * no helpers outside the function body. A light scanner, not a parser: unsure places are simply left unmarked.
 */
export function addMarkers(code: string, file: string): string {
  // Comments become spaces (lines kept) so tags inside them are not marked
  const masked = code.replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, (m) => m.replace(/[^\n]/g, " "));
  const starts = [0];
  for (let i = 0; i < code.length; i++) if (code.charCodeAt(i) === 10) starts.push(i + 1);
  const lineOf = (pos: number) => {
    let lo = 0;
    let hi = starts.length - 1;
    while (lo < hi) {
      const mid = (lo + hi + 1) >> 1;
      if (starts[mid]! <= pos) lo = mid;
      else hi = mid - 1;
    }
    return lo;
  };
  const OPENERS = "(,=?:&|>{}[;";
  const safe = file.replace(/["\\<>]/g, "");
  const tag = /<([a-z][a-z0-9]*(?:-[a-z0-9]+)*)(?=[\s>/])/g;
  let out = "";
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = tag.exec(masked))) {
    const at = m.index;
    // What comes before: an opener character, or the word "return"
    let j = at - 1;
    while (j >= 0 && /\s/.test(masked[j]!)) j--;
    const prev = j >= 0 ? masked[j]! : "(";
    const ok = OPENERS.includes(prev) || (/[a-z]/.test(prev) && /(^|[^\w$])return$/.test(masked.slice(Math.max(0, j - 7), j + 1)));
    if (!ok) continue;
    const end = at + 1 + m[1]!.length;
    if (/^\s+data-raffia-src=/.test(masked.slice(end, end + 20))) continue;
    const line = lineOf(at);
    out += code.slice(last, end) + ` data-raffia-src="${safe}:${line + 1}:${at - starts[line]! + 1}"`;
    last = end;
  }
  return out + code.slice(last);
}
