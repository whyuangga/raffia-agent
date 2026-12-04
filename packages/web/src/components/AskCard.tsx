import { useEffect, useRef, useState } from "react";
import type { AskAnswer, AskQuestion, AskResponse } from "@raffia/shared";
import type { AskPrompt } from "../App";
import { IconCheck } from "./icons";
import { t } from "../i18n";

interface Props {
  prompt: AskPrompt;
  onSubmit: (body: AskResponse) => void;
}

/** One question with a single pick: clicking an option answers right away. */
export function isQuickAsk(questions: AskQuestion[]): boolean {
  return questions.length === 1 && !questions[0].multiple;
}

/** Answers from the card state; null while a question is still open. */
export function collectAnswers(questions: AskQuestion[], picked: Record<string, string[]>, custom: Record<string, string>): AskAnswer[] | null {
  const out: AskAnswer[] = [];
  for (const q of questions) {
    const selected = picked[q.id] ?? [];
    const own = (custom[q.id] ?? "").trim();
    if (!selected.length && !own) return null;
    out.push({ id: q.id, selected, ...(own ? { custom: own } : {}) });
  }
  return out;
}

/** The agent's ask_user questions as choice cards: click an option, or write your own answer. */
export function AskCard({ prompt, onSubmit }: Props) {
  const { questions } = prompt;
  const quick = isQuickAsk(questions);
  const [picked, setPicked] = useState<Record<string, string[]>>({});
  const [custom, setCustom] = useState<Record<string, string>>({});
  const [ownOpen, setOwnOpen] = useState<Record<string, boolean>>({});
  const sent = useRef(false);
  const rootRef = useRef<HTMLDivElement>(null);

  const send = (body: AskResponse) => {
    if (sent.current) return;
    sent.current = true;
    onSubmit(body);
  };

  const answers = collectAnswers(questions, picked, custom);

  const pick = (q: AskQuestion, label: string) => {
    if (quick) {
      send({ answers: [{ id: q.id, selected: [label] }] });
      return;
    }
    setPicked((p) => {
      const cur = p[q.id] ?? [];
      const next = q.multiple ? (cur.includes(label) ? cur.filter((x) => x !== label) : [...cur, label]) : cur[0] === label ? [] : [label];
      return { ...p, [q.id]: next };
    });
    // A single pick replaces an own answer
    if (!q.multiple) setCustom((c) => ({ ...c, [q.id]: "" }));
  };

  const typeOwn = (q: AskQuestion, text: string) => {
    setCustom((c) => ({ ...c, [q.id]: text }));
    if (!q.multiple && text.trim()) setPicked((p) => ({ ...p, [q.id]: [] }));
  };

  // Keys 1–9 pick an option of a single question (not while typing something: an empty composer is fine)
  useEffect(() => {
    if (!quick) return;
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement | null;
      const typing = el && (el.isContentEditable || ((el.tagName === "INPUT" || el.tagName === "TEXTAREA") && (el as HTMLInputElement).value !== ""));
      if (e.ctrlKey || e.metaKey || e.altKey || e.isComposing || typing) return;
      const n = Number(e.key);
      const q = questions[0];
      if (Number.isInteger(n) && n >= 1 && n <= q.options.length) {
        e.preventDefault();
        send({ answers: [{ id: q.id, selected: [q.options[n - 1].label] }] });
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [quick, questions]);

  useEffect(() => {
    rootRef.current?.scrollIntoView?.({ block: "nearest" });
  }, []);

  return (
    <div className="ask-card" ref={rootRef} role="group" aria-label={t("Pertanyaan dari agent")}>
      <span className="confirm-badge ask-badge">{t("Pertanyaan dari agent")}</span>
      {questions.map((q) => {
        const sel = picked[q.id] ?? [];
        const own = custom[q.id] ?? "";
        const open = ownOpen[q.id] || Boolean(own);
        return (
          <fieldset key={q.id} className="ask-q">
            <legend className="ask-question">{q.question}</legend>
            {q.multiple && <div className="ask-hint">{t("Boleh pilih lebih dari satu.")}</div>}
            <div className="ask-options">
              {q.options.map((o, i) => {
                const on = sel.includes(o.label);
                return (
                  <button
                    key={o.label}
                    type="button"
                    className={`ask-option ${on ? "selected" : ""} ${q.multiple ? "multi" : ""}`}
                    aria-pressed={on}
                    onClick={() => pick(q, o.label)}
                  >
                    <span className="ask-key" aria-hidden>
                      {on ? <IconCheck size={12} /> : i + 1}
                    </span>
                    <span className="ask-option-text">
                      <span className="ask-label">{o.label}</span>
                      {o.description && <span className="ask-desc">{o.description}</span>}
                    </span>
                  </button>
                );
              })}
              {q.allowCustom !== false &&
                (open ? (
                  <input
                    className="ask-own"
                    type="text"
                    autoFocus={!own}
                    value={own}
                    placeholder={t("Tulis jawabanmu…")}
                    onChange={(e) => typeOwn(q, e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter" && !e.nativeEvent.isComposing && answers) {
                        e.preventDefault();
                        send({ answers });
                      }
                    }}
                  />
                ) : (
                  <button type="button" className="ask-option ask-own-btn" onClick={() => setOwnOpen((s) => ({ ...s, [q.id]: true }))}>
                    <span className="ask-key" aria-hidden>
                      ✎
                    </span>
                    <span className="ask-option-text">
                      <span className="ask-label">{t("Tulis sendiri…")}</span>
                    </span>
                  </button>
                ))}
            </div>
          </fieldset>
        );
      })}
      <div className="confirm-actions">
        <button type="button" className="btn-secondary" onClick={() => send({ skipped: true })} title={t("Agent memilih sendiri yang paling masuk akal")}>
          {t("Lewati")}
        </button>
        {(!quick || Object.values(custom).some((v) => v.trim())) && (
          <button type="button" className="btn-primary" disabled={!answers} onClick={() => answers && send({ answers })}>
            {t("Kirim jawaban")}
          </button>
        )}
      </div>
    </div>
  );
}
