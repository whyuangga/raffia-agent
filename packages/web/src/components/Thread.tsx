import { Fragment, lazy, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { AskResponse, ChatMessage, ProviderInfo, ToolActivity, TurnCheckItem } from "@raffia/shared";
import type { AskPrompt } from "../App";

import Message, { ToolSteps, WorkingIndicator } from "./Message";
import { IconChevronDown, IconChevronUp } from "./icons";
import { loadChunk } from "../lazyChunk";
import type { EditInfo } from "./EditMessageBox";

// The find-in-chat box: only loaded the first time it is opened
const ChatSearch = lazy(
  loadChunk(
    () => import("./ChatSearch"),
    () => ({
      default: () => <></>,
    })
  )
);

// The ask_user choice cards, edit-message box, and test/check card: only loaded when one shows up
const AskCard = lazy(
  loadChunk(
    () => import("./AskCard").then((m) => ({ default: m.AskCard })),
    () => ({ default: (_p: { prompt: AskPrompt; onSubmit: (body: AskResponse) => void }) => <></> })
  )
);
const CheckRow = lazy(
  loadChunk(
    () => import("./CheckRow"),
    () => ({ default: () => <></> })
  )
);
const EditMessageBox = lazy(
  loadChunk(
    () => import("./EditMessageBox"),
    () => ({ default: () => <></> })
  )
);
import { t } from "../i18n";

import { lastTurnChangedFiles, type CheckState } from "../check";

interface Props {
  messages: ChatMessage[];
  liveActivities: ToolActivity[];
  streaming: boolean;
  askPrompt?: AskPrompt | null;
  onAsk?: (id: string, body: AskResponse) => void;
  onFork: (upToTurn: number, turnId?: number) => void;
  canFork: boolean;
  /** Turn id (stored user message id) → number of files its edit tools changed (turns that can be restored) */
  restoreTurns?: Map<number, number>;
  onRestore?: (turnId: number) => void;
  /** Bumped by the app whenever a conversation's history is (re)loaded: loaded messages don't animate in */
  loadSeq: number;
  /** Older messages are being summarized right now (near the context limit) */
  compacting?: boolean;
  /** Summarizing in pieces: pieces done / in total */
  compactProgress?: { done: number; total: number } | null;
  /** "Continue" under the last reply when it stopped at the tool-step limit */
  onContinue?: () => void;
  /** "Jalankan" under the latest plan card: carry out these tasks */
  onRunPlan?: (tasks: string[]) => void;
  /** Comments on the latest plan card: sent to the AI, which revises the plan (Rencana mode) */
  onPlanComment?: (message: string) => void;
  /** Open another chat (the "also changed in another chat" warning) */
  onOpenChat?: (id: string) => void;
  /** Result file chips: show the file in the right panel */
  onOpenFile?: (path: string) => void;
  /** Ctrl+F search box open (focusTick changes on each Ctrl+F) */
  search?: { focusTick: number; onClose: () => void; seed?: string } | null;
  /** Pin / unpin a user message (the model always keeps it) */
  onPin?: (turnId: number, pinned: boolean) => void;
  /** "Ingat lagi semua" on the summary marker */
  onUncompact?: () => void;
  /** "Edit" on a sent message: send `message` in place of turn `turnId` (the chat after it is replaced) */
  onEditMessage?: (turnId: number, message: string, restoreFiles: boolean) => void;
  /** The edit box asks for the stored message / the files changed since that turn */
  loadEditInfo?: (turnId: number, opts: { files: boolean; content: boolean }) => Promise<EditInfo>;
  /** "Cek tes" is on: "Cek sekarang" under the latest reply that changed files */
  onCheck?: (turnId: number) => void;
  /** "Jalankan cek" inside the verification card (#29) */
  onRunCardCheck?: (turnId: number) => void;
  /** "Minta perbaiki" inside the verification card (#29) */
  onFixCheck?: (item: TurnCheckItem) => void;
  /** This session's "Cek sekarang" (shown under the reply of its turn) */
  check?: CheckState | null;
  onCancelCheck?: () => void;
  /** Retry a turn with another model (#30) without changing the chat's active model */
  onRetryTurn?: (turnId: number, model: string, providerId: string) => void;
  /** #16: Offer saving a completed complex task as a reusable skill */
  onSaveAsSkill?: () => void;
  providers?: ProviderInfo[];
  currentModel?: string;
  currentProviderId?: string;
}

export default function Thread({
  messages,
  liveActivities,
  streaming,
  askPrompt,
  onAsk,
  onFork,
  canFork,
  restoreTurns,
  onRestore,
  loadSeq,
  compacting,
  compactProgress,
  onContinue,
  onRunPlan,
  onPlanComment,
  onOpenChat,
  onOpenFile,
  search,
  onPin,
  onUncompact,
  onEditMessage,
  loadEditInfo,
  onCheck,
  onRunCardCheck,
  onFixCheck,
  check,
  onCancelCheck,
  onRetryTurn,
  onSaveAsSkill,
  providers,
  currentModel,
  currentProviderId,
}: Props) {
  const scrollRef = useRef<HTMLDivElement>(null);
  // Messages at index >= enterFrom were added while watching (sent / streamed) → entrance animation.
  // Mounted mid-send (new chat from Home): animate from the latest user message; opened history: nothing.
  const enterRef = useRef<{ seq: number; from: number } | null>(null);
  if (!enterRef.current) {
    let from = messages.length;
    if (streaming) {
      const lastUser = messages.map((m) => m.role).lastIndexOf("user");
      if (lastUser >= 0) from = lastUser;
    }
    enterRef.current = { seq: loadSeq, from };
  } else if (enterRef.current.seq !== loadSeq) {
    enterRef.current = { seq: loadSeq, from: messages.length };
  } else if (messages.length < enterRef.current.from) {
    enterRef.current.from = messages.length;
  }
  const enterFrom = enterRef.current.from;
  const stickRef = useRef(true);
  // The sent message being edited (its turn id); another loaded chat closes the box
  const [editing, setEditing] = useState<{ turnId: number; seq: number } | null>(null);
  const editingTurn = editing && editing.seq === loadSeq ? editing.turnId : null;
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
  }, [messages, liveActivities, streaming, askPrompt, updateScrollState]);

  // Content also grows between renders (smooth text reveal, images, expanding steps): keep following the bottom
  useEffect(() => {
    const el = scrollRef.current;
    const col = el?.firstElementChild;
    if (!el || !col || typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(() => {
      if (stickRef.current) el.scrollTop = el.scrollHeight;
      updateScrollState();
    });
    ro.observe(col);
    return () => ro.disconnect();
  }, [loadSeq, updateScrollState]);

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
  let turnId: number | undefined;
  const lastIdx = messages.length - 1;
  const last = messages[lastIdx];
  const lastIsEmptyAssistant = streaming && last?.role === "assistant";
  // "Restore" sits on the last assistant message of each turn
  const lastOfTurn = new Set<number>();
  messages.forEach((m, i) => {
    const next = messages[i + 1];
    if (m.role === "assistant" && next?.role !== "assistant" && !next?.steered) lastOfTurn.add(i);
  });
  const lastChanged = Boolean(onCheck) && !streaming && lastTurnChangedFiles(messages);

  return (
    <div className="thread-wrap">
      {search && (
        <Suspense fallback={null}>
          <ChatSearch scrollRef={scrollRef} focusTick={search.focusTick} onClose={search.onClose} seed={search.seed} />
        </Suspense>
      )}
      <div className="thread-scroll" ref={scrollRef} onScroll={updateScrollState}>
        <div className="thread-col" key={loadSeq}>
          {messages.map((m, idx) => {
            // A message slipped in while the agent worked belongs to that turn
            if (m.role === "user" && !m.steered) {
              turn += 1;
              turnId = m.turnId;
            }
            const myTurnId = turnId;
            const isLive = streaming && idx === lastIdx && m.role === "assistant";
            const myTurn = turn;
            const editable =
              onEditMessage && loadEditInfo && m.role === "user" && !m.steered && m.turnId !== undefined ? m.turnId : undefined;
            const isEditing = editable !== undefined && editingTurn === editable;
            return (
              <Fragment key={idx}>
                {m.compactedBefore !== undefined && (
                  <CompactMarker dropped={m.compactDropped} droppedAll={m.compactDroppedAll} count={m.compactCount} onUncompact={onUncompact} />
                )}
                <Message
                  message={m}
                  streaming={isLive}
                  liveActivities={isLive ? liveActivities : undefined}
                  onFork={canFork && m.role === "assistant" && !isLive ? () => onFork(myTurn, myTurnId) : undefined}
                  onRestore={
                    canFork && onRestore && !isLive && lastOfTurn.has(idx) && myTurnId !== undefined && restoreTurns?.has(myTurnId)
                      ? () => onRestore(myTurnId)
                      : undefined
                  }
                  enter={idx >= enterFrom}
                  onOpenFile={onOpenFile}
                  onContinue={onContinue && !streaming && idx === lastIdx && m.role === "assistant" && m.stoppedAtLimit ? onContinue : undefined}
                  onRunPlan={onRunPlan && !streaming && idx === lastIdx && m.role === "assistant" ? onRunPlan : undefined}
                  onPlanComment={onPlanComment && !streaming && idx === lastIdx && m.role === "assistant" ? onPlanComment : undefined}
                  onOpenChat={onOpenChat}
                  onEdit={editable !== undefined && canFork && editingTurn === null ? () => setEditing({ turnId: editable, seq: loadSeq }) : undefined}
                  onPin={onPin && m.role === "user" && !m.steered && m.turnId !== undefined && !isEditing ? () => onPin(m.turnId!, !m.pinned) : undefined}
                  onCheck={
                    lastChanged && idx === lastIdx && m.role === "assistant" && myTurnId !== undefined && check?.phase !== "running" && !m.checks?.items?.length
                      ? () => onCheck!(myTurnId)
                      : undefined
                  }
                  onRetry={
                    onRetryTurn && canFork && !streaming && m.role === "assistant" && lastOfTurn.has(idx) && myTurnId !== undefined
                      ? (model, providerId) => onRetryTurn(myTurnId, model, providerId)
                      : undefined
                  }
                  onSaveAsSkill={onSaveAsSkill && !streaming && idx === lastIdx && m.role === "assistant" ? onSaveAsSkill : undefined}
                  providers={providers}
                  currentModel={currentModel}
                  currentProviderId={currentProviderId}
                  checkSlot={
                    m.role === "assistant" && lastOfTurn.has(idx) && ((check && myTurnId === check.turnId) || m.checks?.items?.length) ? (
                      <Suspense fallback={null}>
                        <CheckRow
                          state={check && myTurnId === check.turnId ? check : undefined}
                          checks={m.checks}
                          onCancel={() => onCancelCheck?.()}
                          onRetry={onCheck && !streaming && check ? () => onCheck(check.turnId) : undefined}
                          onRunCheck={
                            onRunCardCheck && !streaming && idx === lastIdx && myTurnId !== undefined && check?.phase !== "running"
                              ? () => onRunCardCheck(myTurnId)
                              : undefined
                          }
                          onFixCheck={onFixCheck && !streaming ? onFixCheck : undefined}
                        />
                      </Suspense>
                    ) : undefined
                  }
                  editBox={
                    isEditing && editable !== undefined ? (
                      <Suspense fallback={null}>
                        <EditMessageBox
                          content={m.content}
                          filesChanged={[...(restoreTurns?.keys() ?? [])].some((id) => id >= editable)}
                          load={(opts) => loadEditInfo!(editable, opts)}
                          busy={streaming}
                          onCancel={() => setEditing(null)}
                          onSubmit={(message, restoreFiles) => {
                            setEditing(null);
                            onEditMessage!(editable, message, restoreFiles);
                          }}
                        />
                      </Suspense>
                    ) : undefined
                  }
                />
              </Fragment>
            );
          })}

          {streaming && !lastIsEmptyAssistant && liveActivities.length > 0 && (
            <ToolSteps activities={liveActivities} live />
          )}

          {askPrompt && onAsk && (
            <Suspense fallback={null}>
              <AskCard key={askPrompt.id} prompt={askPrompt} onSubmit={(body) => onAsk(askPrompt.id, body)} />
            </Suspense>
          )}

          {streaming && !askPrompt && <WorkingIndicator
              {...(compacting
                ? {
                    label: compactProgress
                      ? t("Meringkas percakapan sebelumnya… (bagian {done} dari {total})", { done: String(compactProgress.done + 1 > compactProgress.total ? compactProgress.total : compactProgress.done + 1), total: String(compactProgress.total) })
                      : t("Meringkas percakapan sebelumnya…"),
                  }
                : {})}
            />}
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

/** Divider above the first message the model still sees word for word; everything above it is summarized. */
export function CompactMarker({ dropped, droppedAll, count, onUncompact }: { dropped?: boolean; droppedAll?: boolean; count?: number; onUncompact?: () => void }) {
  const recall = onUncompact ? (
    <button type="button" className="compact-marker-btn" onClick={onUncompact} title={t("Kirim lagi semua pesan ke model (kalau nanti kepenuhan, diringkas lagi)")}>
      {t("Ingat lagi semua")}
    </button>
  ) : null;
  const n = count ?? 0;
  if (droppedAll)
    return (
      <div className="compact-marker" role="note" title={t("Pesan di atas tidak lagi dikirim ke model supaya percakapan tetap muat. Semuanya tetap tersimpan, terlihat di sini, dan bisa dicari oleh Raffia.")}>
        <span>✂️ {n ? t("Model sudah melupakan {n} pesan lama (masih tersimpan dan bisa dicari)", { n }) : t("Pesan lama dilepas dari ingatan model")}</span>
        {recall}
      </div>
    );
  if (dropped)
    return (
      <div className="compact-marker" role="note" title={t("Sebagian pesan di atas gagal diringkas, jadi dilepas dari ingatan model supaya percakapan tetap muat. Semuanya tetap tersimpan dan terlihat di sini.")}>
        <span>✂️ {t("Sebagian pesan lama dilepas dari ingatan model")}</span>
        {recall}
      </div>
    );
  return (
    <div className="compact-marker" role="note" title={t("Pesan di atas diringkas supaya muat di context model. Semuanya tetap tersimpan dan terlihat di sini.")}>
      <span>📝 {n ? t("{n} pesan lama diringkas (masih tersimpan dan bisa dicari)", { n }) : t("Percakapan sebelumnya diringkas")}</span>
      {recall}
    </div>
  );
}
