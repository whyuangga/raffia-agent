/**
 * Editing a sent message ("Edit" under the user's bubble).
 *
 * A stored message with attachments carries the files' text after the typed text
 * ("\n\n--- File: name ---\n…"): only the typed part is edited, the files are sent along unchanged.
 */

const FILE_BLOCK = "\n\n--- File: ";
/** Shown in the chat right after sending a message with attachments (the stored copy has the files' text) */
const LOCAL_ATTACH_MARK = "\n\n📎 ";

export interface EditableMessage {
  /** The part the user typed (what the edit box shows) */
  text: string;
  /** Attached files, kept as they are */
  files: string;
}

export function splitForEdit(content: string): EditableMessage {
  const i = content.indexOf(FILE_BLOCK);
  return i < 0 ? { text: content, files: "" } : { text: content.slice(0, i), files: content.slice(i) };
}

/** The message sent in place of the old one; null when there is nothing to send. */
export function joinEdited(text: string, files: string): string | null {
  const typed = text.trim();
  if (!typed && !files) return null;
  return typed + files;
}

/** The chat shows this message the short way (just sent with attachments): the full text has to be loaded first. */
export function needsStoredCopy(content: string): boolean {
  return content.includes(LOCAL_ATTACH_MARK);
}
