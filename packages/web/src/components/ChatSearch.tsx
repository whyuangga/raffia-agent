import { useCallback, useEffect, useRef, useState } from "react";
import { t, useLang } from "../i18n";
import {
  clearHighlights,
  counterText,
  firstVisible,
  paintHighlights,
  revealRange,
  searchRanges,
  stepIndex,
} from "../chatSearch";
import { IconChevronDown, IconChevronUp, IconSearch, IconX } from "./icons";

interface Props {
  /** The chat's scrolling area (messages are searched inside it) */
  scrollRef: React.RefObject<HTMLDivElement | null>;
  onClose: () => void;
  /** Changes each time Ctrl+F is pressed again: the box takes the focus and selects its text */
  focusTick: number;
  /** Words to find right away (opened from the sidebar search) */
  seed?: string;
}

/** Small search box at the top right of the chat (Ctrl+F): marks the matches, ↑↓ / Enter go through them. */
export default function ChatSearch({ scrollRef, onClose, focusTick, seed }: Props) {
  useLang();
  const inputRef = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState(seed ?? "");
  const [total, setTotal] = useState(0);
  const [current, setCurrent] = useState(-1);
  const rangesRef = useRef<Range[]>([]);
  const currentRef = useRef(-1);
  currentRef.current = current;

  useEffect(() => {
    if (seed) setQuery(seed);
  }, [seed]);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, [focusTick]);

  /** Finds again; `jump`: start from what's on screen and scroll to it (new words), else keep the place. */
  const refresh = useCallback(
    (jump: boolean) => {
      const root = scrollRef.current;
      if (!root) return;
      const ranges = searchRanges(root, query);
      rangesRef.current = ranges;
      setTotal(ranges.length);
      let idx = jump ? firstVisible(ranges, root) : Math.min(currentRef.current, ranges.length - 1);
      if (idx < 0 && ranges.length) idx = 0;
      setCurrent(idx);
      paintHighlights(ranges, idx);
      if (jump && ranges[idx]) revealRange(ranges[idx], root);
    },
    [query, scrollRef]
  );

  // New words: search right away (a short pause while typing)
  useEffect(() => {
    const id = setTimeout(() => refresh(true), 120);
    return () => clearTimeout(id);
  }, [refresh]);

  // Messages changed (a reply streaming in, a session loaded): the marks follow, the place is kept
  useEffect(() => {
    const root = scrollRef.current;
    if (!root || typeof MutationObserver === "undefined") return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const obs = new MutationObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(() => refresh(false), 250);
    });
    obs.observe(root, { childList: true, subtree: true, characterData: true });
    return () => {
      obs.disconnect();
      clearTimeout(timer);
    };
  }, [refresh, scrollRef]);

  useEffect(() => () => clearHighlights(), []);

  const go = (dir: 1 | -1) => {
    const ranges = rangesRef.current;
    const next = stepIndex(currentRef.current, ranges.length, dir);
    if (next < 0) return;
    setCurrent(next);
    paintHighlights(ranges, next);
    const root = scrollRef.current;
    if (root && ranges[next]) revealRange(ranges[next], root);
  };

  const noResult = query.trim() !== "" && total === 0;
  return (
    <div className="chat-search" role="search" data-search-skip>
      <IconSearch size={14} className="chat-search-icon" />
      <input
        ref={inputRef}
        className={`chat-search-input ${noResult ? "none" : ""}`}
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        placeholder={t("Cari di chat")}
        aria-label={t("Cari di chat")}
        spellCheck={false}
        onKeyDown={(e) => {
          if (e.key === "Enter" && !e.nativeEvent.isComposing) {
            e.preventDefault();
            go(e.shiftKey ? -1 : 1);
          } else if (e.key === "Escape") {
            e.preventDefault();
            onClose();
          }
        }}
      />
      <span className={`chat-search-count ${noResult ? "none" : ""}`} aria-live="polite">
        {query.trim() ? (noResult ? t("Tidak ada") : counterText(current, total)) : ""}
      </span>
      <button type="button" className="ghost-icon xs" onClick={() => go(-1)} disabled={!total} title={t("Hasil sebelumnya (Shift+Enter)")} aria-label={t("Hasil sebelumnya (Shift+Enter)")}>
        <IconChevronUp size={14} />
      </button>
      <button type="button" className="ghost-icon xs" onClick={() => go(1)} disabled={!total} title={t("Hasil berikutnya (Enter)")} aria-label={t("Hasil berikutnya (Enter)")}>
        <IconChevronDown size={14} />
      </button>
      <button type="button" className="ghost-icon xs" onClick={onClose} title={t("Tutup pencarian (Esc)")} aria-label={t("Tutup pencarian (Esc)")}>
        <IconX size={14} />
      </button>
    </div>
  );
}
