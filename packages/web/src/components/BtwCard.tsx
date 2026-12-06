import { useEffect } from "react";
import { t, useLang } from "../i18n";
import Markdown from "./Markdown";
import { IconMessageQuestion, IconX } from "./icons";

export interface BtwState {
  convId: string;
  question: string;
  /** The answer so far */
  answer: string;
  status: "loading" | "done" | "error";
  error?: string;
}

interface Props {
  btw: BtwState;
  onClose: () => void;
}

/**
 * "/btw": the side question and its answer in a small card above the chat box. It is not part of the chat
 * (not saved, never seen by the agent); ✕ or Esc closes it.
 */
export default function BtwCard({ btw, onClose }: Props) {
  useLang();

  // Esc closes the card, unless something else used the key (a menu, a dialog) or focus is elsewhere
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape" || e.defaultPrevented) return;
      const el = e.target as HTMLElement | null;
      if (el && el !== document.body && !el.closest(".btw-card, .composer")) return;
      // A menu (model, access mode) or a dialog is open: Esc closes that one first
      if (document.querySelector(".menu-pop, [role='dialog']")) return;
      e.preventDefault();
      onClose();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [onClose]);

  return (
    <div className="btw-card" role="region" aria-label={t("Tanya sambilan")}>
      <div className="btw-head">
        <IconMessageQuestion size={14} className="btw-icon" />
        <span className="btw-question" title={btw.question}>
          {btw.question}
        </span>
        <button type="button" className="ghost-icon xs" onClick={onClose} aria-label={t("Tutup")} title={t("Tutup (Esc)")}>
          <IconX size={13} />
        </button>
      </div>
      <div className="btw-body" aria-live="polite">
        {btw.answer ? (
          <div className="md">
            <Markdown>{btw.answer}</Markdown>
          </div>
        ) : btw.status === "loading" ? (
          <span className="btw-wait">
            <span className="spinner" aria-hidden="true" />
            {t("Menjawab…")}
          </span>
        ) : null}
        {btw.status === "error" && <div className="btw-error">{btw.error || t("Gagal menjawab. Coba lagi.")}</div>}
      </div>
      <div className="btw-foot">{t("Jawaban sambilan · tidak disimpan ke chat")}</div>
    </div>
  );
}
