/**
 * Kanvas stage 6a: the sticky notes, Pen strokes and moodboards of the shown project. Loaded when the project
 * changes, saved shortly after each change (and right away when the project changes or the Kanvas closes).
 */
import { useCallback, useEffect, useRef, useState } from "react";
import type { KanvasNotes, KanvasSheet } from "@raffia/shared";
import { getKanvasNotes, saveKanvasNotes } from "./api";
import { t } from "./i18n";

const SAVE_DELAY = 500;

export function useKanvasNotes(slug: string | null, onToast: (text: string) => void) {
  const [state, setState] = useState<{ slug: string; data: KanvasNotes } | null>(null);
  const pending = useRef<{ slug: string; data: KanvasNotes } | null>(null);
  const timer = useRef(0);
  const failed = useRef(false);
  const toastRef = useRef(onToast);
  toastRef.current = onToast;

  const flush = useCallback(() => {
    clearTimeout(timer.current);
    const p = pending.current;
    pending.current = null;
    if (!p) return Promise.resolve();
    return saveKanvasNotes(p.slug, p.data).then(
      () => {
        failed.current = false;
      },
      (e: unknown) => {
        // One message per failure streak (not one per keystroke)
        if (!failed.current) toastRef.current((e as Error)?.message || t("Catatan gagal disimpan"));
        failed.current = true;
      }
    );
  }, []);

  useEffect(() => {
    if (!slug) {
      setState(null);
      return;
    }
    let alive = true;
    getKanvasNotes(slug)
      .then((data) => alive && setState({ slug, data }))
      .catch(() => alive && setState({ slug, data: { pages: {}, moodboards: [] } }));
    return () => {
      alive = false;
      void flush();
    };
  }, [slug, flush]);

  useEffect(() => {
    const onHide = () => void flush();
    window.addEventListener("pagehide", onHide);
    return () => {
      window.removeEventListener("pagehide", onHide);
      void flush();
    };
  }, [flush]);

  const notes = state && state.slug === slug ? state.data : null;

  /** Change the notes; saved shortly after (`now` = save right away) */
  const update = useCallback(
    (fn: (n: KanvasNotes) => KanvasNotes, now = false) => {
      setState((s) => {
        if (!s || s.slug !== slug) return s;
        const data = fn(s.data);
        pending.current = { slug: s.slug, data };
        clearTimeout(timer.current);
        timer.current = window.setTimeout(() => void flush(), now ? 0 : SAVE_DELAY);
        return { slug: s.slug, data };
      });
    },
    [slug, flush]
  );

  const setPageSheet = useCallback(
    (key: string, sheet: KanvasSheet) =>
      update((n) => {
        const pages = { ...n.pages };
        if (sheet.notes.length || sheet.strokes.length) pages[key] = sheet;
        else delete pages[key];
        return { ...n, pages };
      }),
    [update]
  );

  const setMoodSheet = useCallback((id: string, sheet: KanvasSheet) => update((n) => ({ ...n, moodboards: n.moodboards.map((m) => (m.id === id ? { ...m, sheet } : m)) })), [update]);

  const replace = useCallback(
    (data: KanvasNotes) => {
      if (!slug) return;
      clearTimeout(timer.current);
      pending.current = null;
      setState({ slug, data });
    },
    [slug]
  );

  return { notes, update, replace, setPageSheet, setMoodSheet, flush };
}
