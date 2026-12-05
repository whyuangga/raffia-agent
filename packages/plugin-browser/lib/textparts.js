/**
 * Long pages read in parts: the text is cut at paragraph (else line, else word) boundaries into pieces of at most
 * `max` characters, so the agent can ask for part 2, 3 … instead of losing everything after the first cut.
 */
export function splitParts(text, max) {
    const parts = [];
    let rest = text.trim();
    const size = Math.max(100, Math.floor(max));
    while (rest.length > size) {
        let cut = -1;
        for (const sep of ["\n\n", "\n", ". ", " "]) {
            const at = rest.lastIndexOf(sep, size);
            if (at >= size * 0.5) {
                cut = at + (sep === ". " ? 1 : 0);
                break;
            }
        }
        if (cut <= 0)
            cut = size;
        parts.push(rest.slice(0, cut).trimEnd());
        rest = rest.slice(cut).trimStart();
    }
    if (rest || !parts.length)
        parts.push(rest);
    return parts;
}
