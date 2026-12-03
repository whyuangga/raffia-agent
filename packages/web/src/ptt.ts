/**
 * Push-to-talk for the composer mic.
 *
 * - Tap (shorter than HOLD_MS): toggle — recording keeps going until the next tap, text lands in the composer.
 * - Hold (HOLD_MS or longer), then release: recording stops and the text is sent right away
 *   (unless "send on release" is switched off on this device, then it only lands in the composer).
 * Same with the keyboard: hold Ctrl+Space on a PC.
 */

export const HOLD_MS = 350;

export type PressKind = "tap" | "hold";

export function pressKind(durationMs: number): PressKind {
  return durationMs >= HOLD_MS ? "hold" : "tap";
}

/** Ctrl+Space alone (no Alt / Shift / Meta). */
export function isPttKey(e: Pick<KeyboardEvent, "code" | "ctrlKey" | "altKey" | "shiftKey" | "metaKey">): boolean {
  return e.code === "Space" && e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey;
}

const SEND_KEY = "raffia.voice.pttSend";

/** Send the transcript when a held mic is released (per device, on by default). */
export function pttSendEnabled(): boolean {
  try {
    return localStorage.getItem(SEND_KEY) !== "0";
  } catch {
    return true;
  }
}

export function setPttSend(on: boolean): void {
  try {
    localStorage.setItem(SEND_KEY, on ? "1" : "0");
  } catch {
    /* storage blocked */
  }
}
