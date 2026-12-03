/**
 * Animation level: "full" (default) or "minimal" (the original, plain look).
 *
 * The effective level is written to <html data-motion="full|minimal">; motion.css only animates under "full".
 * The OS "reduce motion" setting (Windows: Settings → Accessibility → Visual effects → Animation effects; Android:
 * Remove animations) always wins and forces "minimal".
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

export type MotionPref = "full" | "minimal";

const KEY = "raffia.motion";
const listeners = new Set<() => void>();

function readPref(): MotionPref {
  try {
    return localStorage.getItem(KEY) === "minimal" ? "minimal" : "full";
  } catch {
    return "full";
  }
}

let pref: MotionPref = readPref();

const reduceQuery: MediaQueryList | null =
  typeof window !== "undefined" && typeof window.matchMedia === "function"
    ? window.matchMedia("(prefers-reduced-motion: reduce)")
    : null;

export function osReducesMotion(): boolean {
  return Boolean(reduceQuery?.matches);
}

export function getMotionPref(): MotionPref {
  return pref;
}

/** What actually plays: the user's choice, unless the device asks for reduced motion. */
export function effectiveMotion(): MotionPref {
  return pref === "full" && !osReducesMotion() ? "full" : "minimal";
}

export function motionEnabled(): boolean {
  return effectiveMotion() === "full";
}

function apply() {
  if (typeof document !== "undefined") document.documentElement.dataset.motion = effectiveMotion();
  listeners.forEach((l) => l());
}

export function setMotionPref(next: MotionPref) {
  pref = next;
  try {
    localStorage.setItem(KEY, next);
  } catch {
    // storage unavailable: still applies for this session
  }
  apply();
}

reduceQuery?.addEventListener?.("change", apply);
apply();

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

export function useMotionPref(): MotionPref {
  return useSyncExternalStore(subscribe, getMotionPref, getMotionPref);
}

export function useOsReducedMotion(): boolean {
  return useSyncExternalStore(subscribe, osReducesMotion, osReducesMotion);
}

export function useMotionEnabled(): boolean {
  return useSyncExternalStore(subscribe, motionEnabled, motionEnabled);
}

/**
 * Keeps an element mounted for `exitMs` after `open` turns false so it can play an exit animation
 * (`closing` is true meanwhile). With minimal motion it unmounts right away.
 */
export function usePresence(open: boolean, exitMs: number): { mounted: boolean; closing: boolean } {
  const enabled = useMotionEnabled();
  const animate = enabled && exitMs > 0;
  const [mounted, setMounted] = useState(open);

  useEffect(() => {
    if (open) {
      setMounted(true);
      return;
    }
    if (!animate) {
      setMounted(false);
      return;
    }
    const id = window.setTimeout(() => setMounted(false), exitMs);
    return () => window.clearTimeout(id);
  }, [open, animate, exitMs]);

  // Derived during render, so the very first frame after closing already has `closing` (and with minimal motion
  // the element disappears in that same frame instead of lingering until the effect runs).
  const lingering = !open && animate && mounted;
  return { mounted: open || lingering, closing: lingering };
}

/**
 * Smooth streaming: reveals `target` progressively instead of in network-sized jumps.
 * Speed adapts to the backlog so it never falls far behind; when `active` is false (or motion is minimal)
 * the full text shows immediately.
 */
export function useSmoothText(target: string, active: boolean): string {
  const enabled = useMotionEnabled();
  const smooth = active && enabled;
  const [shown, setShown] = useState(smooth ? "" : target);
  const shownRef = useRef(shown);

  useEffect(() => {
    if (!smooth) {
      shownRef.current = target;
      setShown(target);
      return;
    }
    if (!target.startsWith(shownRef.current)) {
      // text was replaced (retry / new message) → start over from what still matches
      shownRef.current = "";
    }
    let raf = 0;
    let last = 0;
    const tick = (now: number) => {
      const cur = shownRef.current;
      const backlog = target.length - cur.length;
      if (backlog <= 0) return; // caught up: wait for the next chunk (effect re-runs on change)
      // ~40 fps is plenty for text and keeps Markdown re-renders cheap on slow PCs
      if (now - last >= 24) {
        last = now;
        const step = Math.max(2, Math.ceil(backlog / 10));
        const next = target.slice(0, cur.length + step);
        shownRef.current = next;
        setShown(next);
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, smooth]);

  return smooth ? shown : target;
}

/* ---------------------------------------------------------------------------------------------
 * Scramble ("decode") text — used by the Home title.
 * ------------------------------------------------------------------------------------------- */

// Elder Futhark runes (U+16A0–16F8), drawn with the bundled Noto Sans Runic so they never show as empty boxes
// on phones without a runic font. The wide ᛗ (M) and ᛞ (D) are left out so glyphs don't spill over narrow letters.
export const SCRAMBLE_GLYPHS = "ᚠᚢᚦᚨᚱᚲᚷᚹᚺᚾᛁᛃᛇᛈᛉᛊᛏᛒᛖᛚᛜᛟ";

const GLYPHS = Array.from(SCRAMBLE_GLYPHS);

export type ScrambleCell = { ch: string; glyph: string; state: "hidden" | "scramble" | "done" };

/**
 * One frame of the scramble at `progress` (0 → 1). Characters wake up left to right as random glyphs and
 * then lock into the real letter, also left to right. Spaces are never scrambled. Pure: `rand` is injected.
 */
export function scrambleFrame(text: string, progress: number, rand: () => number = Math.random): ScrambleCell[] {
  const chars = Array.from(text);
  const n = Math.max(1, chars.length - 1);
  const p = Math.min(1, Math.max(0, progress));
  return chars.map((ch, i) => {
    if (ch.trim() === "") return { ch, glyph: ch, state: "done" };
    const pos = i / n;
    const wake = pos * 0.3; // first glyphs appear right away, the last ones at 30%
    const lock = 0.35 + pos * 0.65; // first letter locks at 35%, the last one exactly at 100%
    if (p >= lock) return { ch, glyph: ch, state: "done" };
    if (p < wake) return { ch, glyph: ch, state: "hidden" };
    return { ch, glyph: GLYPHS[Math.floor(rand() * GLYPHS.length)] ?? ch, state: "scramble" };
  });
}
