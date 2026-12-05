/** Height a full dropdown menu wants (e.g. the model picker: search + list + "Manage providers") */
export const MENU_HEIGHT = 400;
/** With this much room a menu still works fine (its list just scrolls), so it keeps its side */
export const MENU_MIN_ROOM = 260;

/**
 * Which way a dropdown opens: the preferred side, unless that side is short on room and the other side has more
 * (on a phone the start screen's chat box sits at the bottom, so "down" would run off the screen).
 */
export function menuSide(preferred: "up" | "down", above: number, below: number, needed = MENU_HEIGHT): "up" | "down" {
  const room = preferred === "down" ? below : above;
  const other = preferred === "down" ? above : below;
  if (room >= Math.min(needed, MENU_MIN_ROOM) || room >= other) return preferred;
  return preferred === "down" ? "up" : "down";
}
