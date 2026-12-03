import { useCallback, useEffect, useRef, useState } from "react";
import { scrambleFrame, useMotionEnabled, type ScrambleCell } from "../motion";

// Warm up the runic font so the very first frames don't flash a fallback.
try {
  void document.fonts?.load('16px "Noto Sans Runic"', "\u16b1");
} catch {
  // FontFaceSet not available: the font still loads on first use
}

interface Props {
  text: string;
  className?: string;
  /** Total length of one run in ms. */
  duration?: number;
  /** Wait before the first run (lets the title's rise-in start first). */
  delay?: number;
}

/**
 * Heading whose letters "decode" from random glyphs into the real text. Plays on mount and again on hover / tap.
 * Each letter sits on top of an invisible copy of the real one, so the line never changes width while it runs.
 * With minimal motion (or the OS reduce-motion setting) it's just plain text.
 */
export default function ScrambleText({ text, className, duration = 1100, delay = 160 }: Props) {
  const enabled = useMotionEnabled();
  const [cells, setCells] = useState<ScrambleCell[] | null>(() => (enabled ? scrambleFrame(text, 0) : null));
  const raf = useRef(0);
  const timer = useRef(0);
  const running = useRef(false);

  const stop = useCallback(() => {
    cancelAnimationFrame(raf.current);
    window.clearTimeout(timer.current);
    running.current = false;
  }, []);

  const play = useCallback(
    (wait: number) => {
      stop();
      running.current = true;
      let start = 0;
      let last = 0;
      const tick = (now: number) => {
        if (!start) start = now;
        const progress = (now - start) / duration;
        if (progress >= 1) {
          running.current = false;
          setCells(null); // done → plain text node again
          return;
        }
        // new glyphs ~every 45 ms: readable flicker, not a blur, and cheap on slow PCs
        if (now - last >= 45) {
          last = now;
          setCells(scrambleFrame(text, progress));
        }
        raf.current = requestAnimationFrame(tick);
      };
      timer.current = window.setTimeout(() => {
        raf.current = requestAnimationFrame(tick);
      }, wait);
    },
    [duration, stop, text],
  );

  useEffect(() => {
    if (!enabled) {
      stop();
      setCells(null);
      return;
    }
    setCells(scrambleFrame(text, 0));
    play(delay);
    return stop;
  }, [enabled, text, delay, play, stop]);

  const replay = () => {
    if (enabled && !running.current) play(0);
  };

  return (
    <h1 className={className} aria-label={text} onPointerEnter={replay}>
      {cells ? (
        <span className="scramble" aria-hidden="true">
          {cells.map((c, i) =>
            c.state === "done" ? (
              <span key={i}>{c.ch}</span>
            ) : (
              <span key={i} className={`sc-ch ${c.state}`}>
                <span className="sc-real">{c.ch}</span>
                {c.state === "scramble" && <span className="sc-glyph">{c.glyph}</span>}
              </span>
            ),
          )}
        </span>
      ) : (
        text
      )}
    </h1>
  );
}
