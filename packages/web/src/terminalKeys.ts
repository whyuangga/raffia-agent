/** Keys of the built-in terminal → the bytes a terminal program expects (xterm style). */

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
  shiftKey?: boolean;
}

const SPECIAL: Record<string, string> = {
  Enter: "\r",
  Backspace: "\x7f",
  Tab: "\t",
  Escape: "\x1b",
  ArrowUp: "\x1b[A",
  ArrowDown: "\x1b[B",
  ArrowRight: "\x1b[C",
  ArrowLeft: "\x1b[D",
  Home: "\x1b[H",
  End: "\x1b[F",
  Delete: "\x1b[3~",
  Insert: "\x1b[2~",
  PageUp: "\x1b[5~",
  PageDown: "\x1b[6~",
};

/**
 * The bytes for a key press, or null when the key is left to the browser (plain typing goes through the text
 * box's input event; Ctrl+Shift+C / Ctrl+Shift+V and Cmd shortcuts stay copy / paste).
 */
export function keyToInput(e: KeyLike): string | null {
  if (e.metaKey) return null;
  if (e.ctrlKey && e.shiftKey) return null;
  if (e.key === "Tab" && e.shiftKey) return "\x1b[Z";
  if (SPECIAL[e.key] !== undefined) return (e.altKey ? "\x1b" : "") + SPECIAL[e.key];
  if (e.ctrlKey && !e.altKey && e.key.length === 1) {
    const c = e.key.toLowerCase();
    // Ctrl+V pastes (the paste event sends the text)
    if (c === "v") return null;
    if (c >= "a" && c <= "z") return String.fromCharCode(c.charCodeAt(0) - 96);
    if (c === "[") return "\x1b";
    if (c === "\\") return "\x1c";
    if (c === "]") return "\x1d";
    if (c === " " || c === "@") return "\x00";
    return null;
  }
  if (e.altKey && !e.ctrlKey && e.key.length === 1) return `\x1b${e.key}`;
  return null;
}

/** Last N lines of terminal text as a chat code block */
export function terminalSnippet(text: string, lines = 60): string {
  const tail = text.split("\n").slice(-lines).join("\n").replace(/```/g, "ˋˋˋ");
  return `\`\`\`\n${tail}\n\`\`\``;
}
