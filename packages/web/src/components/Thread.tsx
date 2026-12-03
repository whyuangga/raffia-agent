import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ChatMessage, ToolActivity } from "@rune/shared";
import type { ConfirmPrompt } from "../App";
import Message, { ToolSteps, WorkingIndicator } from "./Message";
import { IconChevronDown, IconChevronUp } from "./icons";
import { t, tx } from "../i18n";

interface Props {
  messages: ChatMessage[];
  liveActivities: ToolActivity[];
  streaming: boolean;
  confirmPrompt: ConfirmPrompt | null;
  onConfirm: (id: string, approved: boolean) => void;
  onFork: (upToTurn: number) => void;
  canFork: boolean;
}

export default function Thread({
  messages,
  liveActivities,
  streaming,
  confirmPrompt,
  onConfirm,
  onFork,
  canFork,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  const stickRef = useRef(true);
  const [canUp, setCanUp] = useState(false);
  const [canDown, setCanDown] = useState(false);

  const updateScrollState = useCallback(() => {
    const el = scrollRef.current;
    if (!el) return;
    const distanceFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight;
    stickRef.current = distanceFromBottom < 80;
    setCanUp(el.scrollTop > 8);
    setCanDown(distanceFromBottom > 8);
  }, []);

  // Stick to bottom while streaming unless the user scrolled up
  useLayoutEffect(() => {
    const el = scrollRef.current;
    if (el && stickRef.current) {
      el.scrollTop = el.scrollHeight;
    }
    updateScrollState();
  }, [messages, liveActivities, streaming, confirmPrompt, updateScrollState]);

  useEffect(() => {
    const onResize = () => updateScrollState();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [updateScrollState]);

  const scrollUp = () => {
    const el = scrollRef.current;
    if (!el) return;
    // Jump to the previous user message above the viewport, or the top
    const users = Array.from(el.querySelectorAll<HTMLElement>(".msg-user"));
    const target = users
      .reverse()
      .find((u) => u.offsetTop < el.scrollTop - 4);
    el.scrollTo({ top: target ? target.offsetTop - 12 : 0, behavior: "smooth" });
  };

  const scrollDown = () => {
    const el = scrollRef.current;
    if (!el) return;
    el.scrollTo({ top: el.scrollHeight, behavior: "smooth" });
  };

  // Map display index -> user turn index (for fork)
  let turn = -1;
  const lastIdx = messages.length - 1;
  const last = messages[lastIdx];
  const lastIsEmptyAssistant = streaming && last?.role === "assistant";

  return (
    <div className="thread-wrap">
      <div className="thread-scroll" ref={scrollRef} onScroll={updateScrollState}>
        <div className="thread-col">
          {messages.map((m, idx) => {
            if (m.role === "user") turn += 1;
            const isLive = streaming && idx === lastIdx && m.role === "assistant";
            const myTurn = turn;
            return (
              <Message
                key={idx}
                message={m}
                streaming={isLive}
                liveActivities={isLive ? liveActivities : undefined}
                onFork={canFork && m.role === "assistant" && !isLive ? () => onFork(myTurn) : undefined}
              />
            );
          })}

          {streaming && !lastIsEmptyAssistant && liveActivities.length > 0 && (
            <ToolSteps activities={liveActivities} />
          )}

          {confirmPrompt && (
            <div className="confirm-card">
              <div className="confirm-text">
                <span className="confirm-badge">{t("Butuh izin")}</span>
                {confirmPrompt.reason ? (
                  <span>{confirmPrompt.reason}</span>
                ) : (
                  <span>
                    {tx("Izinkan {tool} menjalankan {action}?", {
                      tool: <strong>{confirmPrompt.tool}</strong>,
                      action: <strong>{confirmPrompt.action}</strong>,
                    })}
                  </span>
                )}
                <code>{JSON.stringify(confirmPrompt.args)}</code>
              </div>
              <div className="confirm-actions">
                <button type="button" className="btn-secondary" onClick={() => onConfirm(confirmPrompt.id, false)}>
                  {t("Tolak")}
                </button>
                <button type="button" className="btn-primary" onClick={() => onConfirm(confirmPrompt.id, true)}>
                  {t("Izinkan")}
                </button>
              </div>
            </div>
          )}

          {streaming && <WorkingIndicator />}
          <div className="thread-end" />
        </div>
      </div>

      <div className="scroll-btns">
        <button type="button" className="round-btn" onClick={scrollUp} disabled={!canUp} aria-label={t("Scroll ke atas")}>
          <IconChevronUp size={15} />
        </button>
        <button type="button" className="round-btn" onClick={scrollDown} disabled={!canDown} aria-label={t("Scroll ke bawah")}>
          <IconChevronDown size={15} />
        </button>
      </div>
    </div>
  );
}
