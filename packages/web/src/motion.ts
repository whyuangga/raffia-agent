/**
 * Animation level: "full" (default) or "minimal" (the original, plain look).
 *
 * The effective level is written to <html data-motion="full|minimal">; motion.css only animates under "full".
 * The OS "reduce motion" setting (Windows: Settings → Accessibility → Visual effects → Animation effects; Android:
 * Remove animations) always wins and forces "minimal".
 */
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

export type MotionPref = "full" | "minimal";

const KEY = "rune.motion";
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
  const [mounted, setMounted] = useState(open);
  const [closing, setClosing] = useState(false);

  useEffect(() => {
    if (open) {
      setMounted(true);
      setClosing(false);
      return;
    }
    if (!mounted) return;
    if (!motionEnabled() || exitMs <= 0) {
      setMounted(false);
      setClosing(false);
      return;
    }
    setClosing(true);
    const id = window.setTimeout(() => {
      setMounted(false);
      setClosing(false);
    }, exitMs);
    return () => window.clearTimeout(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, exitMs]);

  return { mounted: open || mounted, closing: !open && closing };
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
