import { Fragment, lazy, memo, Suspense, useEffect, useRef, useState, type ReactNode } from "react";
import Markdown from "./Markdown";
import { loadChunk } from "../lazyChunk";
import {
  SUBAGENT_TOOL,
  type ChatMessage,
  type FileChange,
  type PlanProgress,
  type ProposedPlan,
  type ProviderInfo,
  type SharedFileWarning,
  type ToolActivity,
} from "@raffia/shared";
import { formatDuration, shortModelName, toolLabel } from "../format";
import { changedFiles, formatWorked, isLongTask, planOf, showWorked, stepLabel, stepsSummary, type ChangedFile } from "../steps";
import {
  IconBook,
  IconCheck,
  IconCheckCircle,
  IconChevronLeft,
  IconChevronRight,
  IconCircle,
  IconCopy,
  IconFile,
  IconFork,
  IconListChecks,
  IconMessage,
  IconBot,
  IconPencil,
  IconPin,
  IconPinOff,
  IconPlay,
  IconPlus,
  IconRefresh,
  IconUndo,
  IconWrench,
  IconX,
  IconSteer,
  IconFlask,
  IconBrain,
  IconShieldAlert,
} from "./icons";

const RetryMenu = lazy(
  loadChunk(
    () => import("./RetryMenu"),
    () => ({ default: () => <></> })
  )
);
import { t, useLang } from "../i18n";
import { useSmoothText } from "../motion";
import { DiffCounts, DiffView, diffTotals } from "./DiffView";
import { baseName } from "../files";
import { splitMentions } from "../commands";
import { planCommentMessage, selectionIn, shortQuote, type PlanComment } from "../planComments";

interface Props {
  message: ChatMessage;
  streaming?: boolean;
  liveActivities?: ToolActivity[];
  onFork?: () => void;
  /** Undo the file changes made since this turn (shown when the turn changed files) */
  onRestore?: () => void;
  /** Newly added in this session (not loaded history) → plays the entrance animation */
  enter?: boolean;
  /** The reply stopped at the tool-step limit and is the latest one: offer "Continue" */
  onContinue?: () => void;
  /** Result file chips under the reply open the file in the right panel */
  onOpenFile?: (path: string) => void;
  /** The latest reply proposed a plan: "Setujui dan lanjutkan" carries out its (edited) tasks */
  onRunPlan?: (tasks: string[]) => void;
  /** The latest plan card: comments on parts of it go back to the AI (still in Rencana mode) */
  onPlanComment?: (message: string) => void;
  /** "Another chat changed this file": open that chat */
  onOpenChat?: (id: string) => void;
  /** role === "user": "Edit" under the bubble (edit the message and redo the chat from there) */
  onEdit?: () => void;
  /** role === "user": pin / unpin (the model always keeps a pinned message) */
  onPin?: () => void;
  /** role === "user": the edit box shown instead of the bubble while editing */
  editBox?: ReactNode;
  /** The latest reply changed files and "Cek tes" is on: "Cek sekarang" runs the project's tests */
  onCheck?: () => void;
  /** The result of "Cek sekarang" / verification card (#29) for this reply */
  checkSlot?: ReactNode;
  /** Retry this turn with another model (#30) without changing the chat's active model */
  onRetry?: (model: string, providerId: string) => void;
  /** #16: Offer to save a completed multi-step workflow as a reusable skill (always asks user approval) */
  onSaveAsSkill?: () => void;
  providers?: ProviderInfo[];
  currentModel?: string;
  currentProviderId?: string;
}

function Message(props: Props) {
  useLang(); // memo: re-render when the UI language changes
  const { message, enter } = props;
  if (message.role === "user") {
    return (
      <div className={`msg msg-user ${message.steered ? "steered" : ""} ${props.editBox ? "editing" : ""} ${enter ? "enter" : ""}`}>
        {message.steered && (
          <span className="steered-label">
            <IconSteer size={12} />
            {t("diselipkan saat bekerja")}
          </span>
        )}
        {props.editBox ?? (
          <div className="user-bubble">
            <UserText text={message.content} onOpenFile={props.onOpenFile} />
          </div>
        )}
        {(props.onEdit || props.onPin) && !props.editBox && (
          <div className={`user-actions ${message.pinned ? "pinned" : ""}`}>
            {props.onPin && (
              <button
                type="button"
                className={`ghost-icon sm ${message.pinned ? "on" : ""}`}
                onClick={props.onPin}
                aria-pressed={!!message.pinned}
                title={message.pinned ? t("Lepas sematan (model boleh meringkasnya)") : t("Sematkan: model selalu mengingat pesan ini, juga setelah diringkas")}
                aria-label={message.pinned ? t("Lepas sematan pesan") : t("Sematkan pesan")}
              >
                {message.pinned ? <IconPinOff size={14} /> : <IconPin size={14} />}
              </button>
            )}
            {props.onEdit && (
              <button type="button" className="ghost-icon sm" onClick={props.onEdit} title={t("Edit pesan")} aria-label={t("Edit pesan")}>
                <IconPencil size={14} />
              </button>
            )}
          </div>
        )}
        {message.pinned && props.editBox === undefined && (
          <span className="user-pinned" title={t("Disematkan: model selalu mengingat pesan ini")}>
            <IconPin size={11} /> {t("Disematkan")}
          </span>
        )}
      </div>
    );
  }
  if (message.role === "tool") return null;
  return <AssistantMessage {...props} />;
}

/** The user's text with its @file mentions as chips (a file opens in the right panel). */
function UserText({ text, onOpenFile }: { text: string; onOpenFile?: (path: string) => void }) {
  if (!text.includes("@")) return <>{text}</>;
  return (
    <>
      {splitMentions(text).map((part, i) =>
        !part.mention ? (
          <Fragment key={i}>{part.text}</Fragment>
        ) : onOpenFile && !part.mention.endsWith("/") ? (
          <button
            key={i}
            type="button"
            className="mention-chip"
            onClick={() => onOpenFile(part.mention!)}
            title={t("Buka {path}", { path: part.mention })}
          >
            {part.text}
          </button>
        ) : (
          <span key={i} className="mention-chip">
            {part.text}
          </span>
        )
      )}
    </>
  );
}

function AssistantMessage({
  message,
  streaming,
  liveActivities,
  onFork,
  onRestore,
  onContinue,
  onOpenFile,
  onRunPlan,
  onPlanComment,
  onOpenChat,
  enter,
  onCheck,
  checkSlot,
  onRetry,
  onSaveAsSkill,
  providers,
  currentModel,
  currentProviderId,
}: Props) {
  const alts = message.altReplies ?? [];
  const [verIdx, setVerIdx] = useState(alts.length);
  const [retryOpen, setRetryOpen] = useState(false);
  useEffect(() => {
    setVerIdx(alts.length);
  }, [alts.length]);

  const viewingAlt = !streaming && verIdx < alts.length ? alts[verIdx] : null;
  const live = !viewingAlt && Boolean(liveActivities && liveActivities.length > 0);
  const activities = viewingAlt ? [] : live ? liveActivities! : message.activities ?? [];
  const rawContent = viewingAlt ? viewingAlt.content : message.content;
  // Streamed text is revealed smoothly instead of in network-sized jumps
  const content = useSmoothText(rawContent, Boolean(streaming && !viewingAlt));
  const hasText = content.trim().length > 0;
  const rawWorked = viewingAlt ? viewingAlt.workedMs : message.workedMs;
  const rawThought = viewingAlt ? undefined : message.thoughtMs;
  const activeModel = viewingAlt ? viewingAlt.model : message.replyModel;
  // Long tasks end with a "Ringkasan" card (what was done + the changed files); it also carries the work time
  const summaryCard = !viewingAlt && !streaming && !live && activities.length > 0 && isLongTask(activities.length, rawWorked);
  const worked = !streaming && !summaryCard && showWorked(rawWorked, activities.length) ? rawWorked : undefined;
  // Plan mode: the proposed plan (editable + "Jalankan" on the latest reply); carrying one out: its ticked tasks
  const plan = streaming || viewingAlt ? null : planOf(activities);

  return (
    <div className={`msg msg-assistant ${enter ? "enter" : ""}`}>
      {!streaming && alts.length > 0 && (
        <div className="msg-thought" role="group" aria-label={t("Versi jawaban")}>
          <button
            type="button"
            className="ghost-icon sm"
            disabled={verIdx <= 0}
            onClick={() => setVerIdx((i) => Math.max(0, i - 1))}
            title={t("Versi sebelumnya")}
            aria-label={t("Versi sebelumnya")}
          >
            <IconChevronLeft size={13} />
          </button>
          <span>
            {verIdx + 1}/{alts.length + 1}
            {activeModel ? ` · ${shortModelName(activeModel)}` : ""}
          </span>
          <button
            type="button"
            className="ghost-icon sm"
            disabled={verIdx >= alts.length}
            onClick={() => setVerIdx((i) => Math.min(alts.length, i + 1))}
            title={t("Versi berikutnya")}
            aria-label={t("Versi berikutnya")}
          >
            <IconChevronRight size={13} />
          </button>
        </div>
      )}

      {!viewingAlt && message.planProgress && <PlanProgressCard progress={message.planProgress} live={Boolean(streaming)} />}

      {typeof rawThought === "number" && rawThought >= 1000 && (
        <div className="msg-thought" title={t("Lama model berpikir sebelum menjawab (semua langkah dijumlah)")}>
          <IconBrain size={13} />
          <span>{t("Berpikir {time}", { time: formatWorked(rawThought) })}</span>
        </div>
      )}

      {activities.length > 0 && <ToolSteps activities={activities} live={live || Boolean(streaming)} />}

      {hasText && (
        <div className={`md ${streaming ? "streaming" : ""}`}>
          <Markdown
            components={{
              code({ className, children, ...rest }) {
                const match = /language-([\w-]+)/.exec(className || "");
                const codeString = String(children).replace(/\n$/, "");
                const isBlock = Boolean(match) || codeString.includes("\n");
                if (!isBlock) {
                  return (
                    <code className="inline-code" {...rest}>
                      {children}
                    </code>
                  );
                }
                return <CodeBlock language={match?.[1] ?? ""} value={codeString} />;
              },
              pre({ children }) {
                return <>{children}</>;
              },
              a({ href, children }) {
                return (
                  <a href={href} target="_blank" rel="noreferrer">
                    {children}
                  </a>
                );
              },
            }}
          >
            {content}
          </Markdown>
        </div>
      )}

      {plan && <PlanCard plan={plan} onRun={onRunPlan} onComment={onPlanComment} />}

      {!viewingAlt && message.sharedFiles && message.sharedFiles.length > 0 && <SharedFilesNote files={message.sharedFiles} onOpenChat={onOpenChat} />}

      {summaryCard && (
        <SummaryCard activities={activities} files={message.files} changes={message.fileChanges} workedMs={rawWorked} onOpen={onOpenFile} />
      )}

      {!viewingAlt && !streaming && !summaryCard && onOpenFile && message.files && message.files.length > 0 && (
        <ResultFiles files={message.files} onOpen={onOpenFile} />
      )}

      {(hasText || onRestore || onCheck || onRetry || worked !== undefined) && !streaming && (
        <div className="msg-actions" style={{ position: "relative" }}>
          {hasText && <CopyButton value={rawContent} />}
          {onRetry && (
            <button
              type="button"
              className="msg-restore"
              onClick={() => setRetryOpen((v) => !v)}
              title={t("Ulangi jawaban ini dengan model lain tanpa mengganti model chat")}
            >
              <IconRefresh size={13} />
              <span>{t("Ulangi…")}</span>
            </button>
          )}
          {retryOpen && onRetry && (
            <Suspense fallback={null}>
              <RetryMenu
                providers={providers ?? []}
                currentModel={message.replyModel ?? currentModel}
                currentProviderId={currentProviderId}
                onSelect={onRetry}
                onClose={() => setRetryOpen(false)}
              />
            </Suspense>
          )}
          {!viewingAlt && onCheck && (
            <button type="button" className="msg-restore msg-check" onClick={onCheck} title={t("Jalankan tes proyek untuk perubahan ini")}>
              <IconFlask size={14} />
              <span>{t("Cek sekarang")}</span>
            </button>
          )}
          {!viewingAlt && onRestore && (
            <button type="button" className="msg-restore" onClick={onRestore} title={t("Kembalikan file yang diubah sejak pesan ini")}>
              <IconUndo size={14} />
              <span>{t("Kembalikan")}</span>
            </button>
          )}
          {!viewingAlt &&
            onSaveAsSkill &&
            (Boolean(summaryCard) || activities.length > 0 || rawContent.trim().length >= 400) &&
            !activities.some((a) => a.name === "save_skill" || a.name === "improve_skill") && (
            <button
              type="button"
              className="msg-restore"
              onClick={onSaveAsSkill}
              title={t("Simpan cara pengerjaan tugas ini sebagai skill (dengan persetujuan)")}
            >
              <IconBook size={13} />
              <span>{t("Jadikan skill")}</span>
            </button>
          )}
          {!viewingAlt && onFork && (
            <button type="button" className="ghost-icon sm" onClick={onFork} title={t("Fork sesi dari sini")}>
              <IconFork size={15} />
            </button>
          )}
          {worked !== undefined && (
            <span className="msg-worked" title={t("Waktu kerja Raffia untuk jawaban ini (tidak termasuk menunggu jawabanmu)")}>
              {t("Bekerja selama {time}", { time: formatWorked(worked) })}
            </span>
          )}
        </div>
      )}

      {!viewingAlt && !streaming && checkSlot}

      {onContinue && !streaming && message.limitDone && (
        <div className="msg-continue quiet">
          <button type="button" className="msg-continue-link" onClick={onContinue}>
            {t("Masih ada yang kurang? Lanjutkan")}
          </button>
        </div>
      )}
      {onContinue && !streaming && !message.limitDone && (
        <div className="msg-continue">
          <button type="button" className="btn-primary msg-continue-btn" onClick={onContinue}>
            <IconPlay size={13} />
            <span>{t("Lanjutkan")}</span>
          </button>
          <span className="msg-continue-hint">{t("Batas langkah tercapai. Klik untuk meneruskan tugas ini.")}</span>
        </div>
      )}
    </div>
  );
}

export default memo(Message);

const VISIBLE_FILES = 4;

/** Plan mode: the proposed plan as a small document. On the latest reply the tasks can be edited, parts of the plan
 * commented on (the AI revises it, still in Rencana mode) and the plan approved ("Setujui dan lanjutkan"). */
function PlanCard({ plan, onRun, onComment }: { plan: ProposedPlan; onRun?: (tasks: string[]) => void; onComment?: (message: string) => void }) {
  const [tasks, setTasks] = useState(plan.tasks);
  const [focusLast, setFocusLast] = useState(false);
  const [comments, setComments] = useState<PlanComment[]>([]);
  const [draft, setDraft] = useState<{ key: string; quote: string; text: string } | null>(null);
  const listRef = useRef<HTMLOListElement>(null);
  const targets = useRef(new Map<string, HTMLElement>());
  useEffect(() => {
    if (!focusLast) return;
    const inputs = listRef.current?.querySelectorAll("input.plan-input");
    (inputs?.[inputs.length - 1] as HTMLInputElement | undefined)?.focus();
    setFocusLast(false);
  }, [focusLast]);
  const editable = Boolean(onRun);
  const canComment = editable && Boolean(onComment);
  const ready = tasks.map((x) => x.trim()).filter(Boolean);
  const setAt = (i: number, v: string) => setTasks((prev) => prev.map((x, j) => (j === i ? v : x)));
  const add = () => {
    setTasks((prev) => [...prev, ""]);
    setFocusLast(true);
  };
  const target = (key: string) => (el: HTMLElement | null) => {
    if (el) targets.current.set(key, el);
    else targets.current.delete(key);
  };
  /** Comment on this part: the text marked inside it, else the whole part */
  const startComment = (key: string, whole: string) => {
    const quote = selectionIn(targets.current.get(key) ?? null).trim() || whole;
    setDraft({ key, quote, text: "" });
  };
  const addDraft = () => {
    if (!draft || !draft.text.trim()) return;
    setComments((prev) => [...prev, { quote: draft.quote, text: draft.text.trim() }]);
    setDraft(null);
  };
  const cmtButton = (key: string, whole: string) =>
    canComment ? (
      <button
        type="button"
        className="ghost-icon sm plan-cmt-btn"
        title={t("Komentari bagian ini (tandai teksnya dulu untuk mengomentari sebagian)")}
        aria-label={t("Komentari bagian ini")}
        // Keep the marked text: the click must not clear the selection first
        onMouseDown={(e) => e.preventDefault()}
        onClick={() => startComment(key, whole)}
      >
        <IconMessage size={13} />
      </button>
    ) : null;
  const draftBox = (key: string) =>
    draft && draft.key === key ? (
      <div className="plan-cmt-draft">
        <div className="plan-cmt-quote">“{shortQuote(draft.quote, 140)}”</div>
        <textarea
          className="field plan-cmt-input"
          rows={2}
          autoFocus
          value={draft.text}
          placeholder={t("Apa yang perlu diubah di bagian ini?")}
          aria-label={t("Komentar")}
          onChange={(e) => setDraft({ ...draft, text: e.target.value })}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
              e.preventDefault();
              addDraft();
            } else if (e.key === "Escape") {
              e.preventDefault();
              setDraft(null);
            }
          }}
        />
        <div className="plan-cmt-actions">
          <button type="button" className="btn-secondary sm" onClick={() => setDraft(null)}>
            {t("Batal")}
          </button>
          <button type="button" className="btn-primary sm" disabled={!draft.text.trim()} onClick={addDraft}>
            {t("Tambah komentar")}
          </button>
        </div>
      </div>
    ) : null;
  const sendComments = () => {
    if (!onComment || !comments.length) return;
    onComment(planCommentMessage(comments, { before: plan.tasks, after: tasks }));
  };
  return (
    <section className="plan-card" aria-label={t("Rencana")}>
      <header className="plan-head">
        <IconListChecks size={15} />
        <span className="plan-title">{t("Rencana")}</span>
        <span className="plan-count">{t("{n} tugas", { n: editable ? ready.length : plan.tasks.length })}</span>
      </header>
      <div className="plan-cmt-target" ref={target("summary")}>
        <p className="plan-summary">{plan.summary}</p>
        {cmtButton("summary", plan.summary)}
      </div>
      {draftBox("summary")}
      {plan.files && plan.files.length > 0 && (
        <div className="plan-section">
          <div className="plan-label">{t("File yang akan disentuh")}</div>
          <ul className="plan-files">
            {plan.files.map((f) => (
              <li key={f} title={f}>
                <IconFile size={12} />
                <span>{f}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {plan.notes && plan.notes.length > 0 && (
        <div className="plan-section">
          <div className="plan-label">{t("Perlu diperhatikan")}</div>
          <ul className="plan-notes">
            {plan.notes.map((n, i) => (
              <li key={i}>
                <div className="plan-cmt-target" ref={target(`note-${i}`)}>
                  <span>{n}</span>
                  {cmtButton(`note-${i}`, n)}
                </div>
                {draftBox(`note-${i}`)}
              </li>
            ))}
          </ul>
        </div>
      )}
      <div className="plan-section">
        <div className="plan-label">{t("Tugas")}</div>
        <ol className="plan-tasks" ref={listRef}>
          {(editable ? tasks : plan.tasks).map((task, i) => (
            <li key={i} className="plan-task-wrap">
              <div className="plan-task" ref={target(`task-${i}`)}>
                <span className="plan-num">{i + 1}.</span>
                {editable ? (
                  <>
                    <input
                      className="plan-input"
                      value={task}
                      aria-label={t("Tugas {n}", { n: i + 1 })}
                      placeholder={t("Tulis tugasnya…")}
                      onChange={(e) => setAt(i, e.target.value)}
                      onKeyDown={(e) => {
                        if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                          e.preventDefault();
                          add();
                        }
                      }}
                    />
                    {task.trim() && cmtButton(`task-${i}`, t("Tugas {n}: {x}", { n: i + 1, x: task.trim() }))}
                    <button
                      type="button"
                      className="ghost-icon sm plan-remove"
                      title={t("Hapus tugas")}
                      aria-label={t("Hapus tugas")}
                      onClick={() => setTasks((prev) => prev.filter((_, j) => j !== i))}
                    >
                      <IconX size={13} />
                    </button>
                  </>
                ) : (
                  <span className="plan-text">{task}</span>
                )}
              </div>
              {draftBox(`task-${i}`)}
            </li>
          ))}
        </ol>
        {editable && (
          <button type="button" className="plan-add" onClick={add}>
            <IconPlus size={13} />
            <span>{t("Tambah tugas")}</span>
          </button>
        )}
      </div>
      {comments.length > 0 && (
        <div className="plan-section">
          <div className="plan-label">{t("Komentar ({n})", { n: comments.length })}</div>
          <ul className="plan-cmts">
            {comments.map((c, i) => (
              <li key={i} className="plan-cmt">
                <div className="plan-cmt-body">
                  <div className="plan-cmt-quote">“{shortQuote(c.quote, 140)}”</div>
                  <div className="plan-cmt-text">{c.text}</div>
                </div>
                <button
                  type="button"
                  className="ghost-icon sm"
                  title={t("Hapus komentar")}
                  aria-label={t("Hapus komentar")}
                  onClick={() => setComments((prev) => prev.filter((_, j) => j !== i))}
                >
                  <IconX size={13} />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {editable && (
        <footer className="plan-foot">
          {comments.length > 0 && onComment && (
            <button type="button" className="btn-primary plan-run" onClick={sendComments}>
              <IconMessage size={13} />
              <span>{t("Kirim komentar ({n})", { n: comments.length })}</span>
            </button>
          )}
          <button
            type="button"
            className={`${comments.length > 0 ? "btn-secondary" : "btn-primary"} plan-run`}
            disabled={!ready.length}
            title={comments.length > 0 ? t("Komentar yang belum dikirim tidak ikut") : undefined}
            onClick={() => onRun!(ready)}
          >
            <IconPlay size={13} />
            <span>{t("Setujui dan lanjutkan")}</span>
          </button>
          <span className="plan-hint">
            {canComment
              ? comments.length > 0
                ? t("Raffia akan merevisi rencananya dulu, belum mengubah apa pun.")
                : t("Klik ikon komentar di bagian yang ingin diubah, atau balas di chat.")
              : t("Atau balas di chat untuk mengubah rencananya.")}
          </span>
        </footer>
      )}
    </section>
  );
}

/** Carrying out an approved plan: the tasks, ticked off as Raffia finishes them. */
function PlanProgressCard({ progress, live }: { progress: PlanProgress; live: boolean }) {
  const doneCount = progress.done.filter(Boolean).length;
  const current = live ? progress.done.findIndex((d) => !d) : -1;
  return (
    <section className="plan-card progress" aria-label={t("Rencana")}>
      <header className="plan-head">
        <IconListChecks size={15} />
        <span className="plan-title">{t("Rencana")}</span>
        <span className="plan-count">{t("{done}/{n} selesai", { done: doneCount, n: progress.tasks.length })}</span>
      </header>
      <ol className="plan-tasks">
        {progress.tasks.map((task, i) => (
          <li key={i} className={`plan-task ${progress.done[i] ? "done" : ""} ${i === current ? "current" : ""}`}>
            {progress.done[i] ? <IconCheckCircle size={14} className="plan-check" /> : <IconCircle size={14} className="plan-check" />}
            <span className="plan-text">{task}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}
const CARD_FILES = 5;

/** After a long task: what Raffia did (step summary + work time) and the files it changed, each one click away. */
function SummaryCard({
  activities,
  files,
  changes,
  workedMs,
  onOpen,
}: {
  activities: ToolActivity[];
  files?: string[];
  changes?: FileChange[];
  workedMs?: number;
  onOpen?: (path: string) => void;
}) {
  const [all, setAll] = useState(false);
  const changed = changedFiles(activities, files, changes);
  const shown = all ? changed : changed.slice(0, CARD_FILES);
  return (
    <section className="summary-card" aria-label={t("Ringkasan")}>
      <header className="summary-head">
        <IconCheckCircle size={15} />
        <span className="summary-title">{t("Ringkasan")}</span>
        {typeof workedMs === "number" && workedMs >= 1000 && (
          <span className="summary-time" title={t("Waktu kerja Raffia untuk jawaban ini (tidak termasuk menunggu jawabanmu)")}>
            {t("Bekerja selama {time}", { time: formatWorked(workedMs) })}
          </span>
        )}
      </header>
      <p className="summary-steps">{stepsSummary(activities, changed.length)}</p>
      {changed.length > 0 && (
        <ul className="summary-files" aria-label={t("File yang berubah")}>
          {shown.map((f) => (
            <li key={f.path}>
              <SummaryFile file={f} onOpen={onOpen} />
            </li>
          ))}
          {!all && changed.length > CARD_FILES && (
            <li>
              <button type="button" className="summary-more" onClick={() => setAll(true)}>
                {t("+{n} lainnya", { n: changed.length - CARD_FILES })}
              </button>
            </li>
          )}
        </ul>
      )}
    </section>
  );
}

function SummaryFile({ file, onOpen }: { file: ChangedFile; onOpen?: (path: string) => void }) {
  const slash = file.path.lastIndexOf("/");
  const dir = slash > 0 ? file.path.slice(0, slash) : "";
  const body = (
    <>
      <IconFile size={13} />
      <span className="summary-file-name">{baseName(file.path)}</span>
      <span className="summary-file-dir">{dir}</span>
      {file.kind === "create" && <span className="diff-kind create">{t("baru")}</span>}
      {file.kind === "delete" && <span className="diff-kind delete">{t("dihapus")}</span>}
      {file.kind === "edit" && file.from && (
        <span className="diff-kind" title={t("Dipindah dari {path}", { path: file.from })}>
          {t("dipindah")}
        </span>
      )}
      <DiffCounts added={file.added} removed={file.removed} />
    </>
  );
  return onOpen && file.openable ? (
    <button type="button" className="summary-file" onClick={() => onOpen(file.path)} title={t("Buka {path} di panel kanan", { path: file.path })}>
      {body}
    </button>
  ) : (
    <div className="summary-file static" title={file.path}>
      {body}
    </div>
  );
}

/** Files the reply created or changed: one click shows the file in the right panel. */
function ResultFiles({ files, onOpen }: { files: string[]; onOpen: (path: string) => void }) {
  const [all, setAll] = useState(false);
  const shown = all ? files : files.slice(0, VISIBLE_FILES);
  return (
    <div className="msg-files" aria-label={t("File hasil")}>
      {shown.map((f) => (
        <button key={f} type="button" className="msg-file" onClick={() => onOpen(f)} title={t("Buka {path} di panel kanan", { path: f })}>
          <IconFile size={13} />
          <span className="msg-file-name">{baseName(f)}</span>
        </button>
      ))}
      {!all && files.length > VISIBLE_FILES && (
        <button type="button" className="msg-file more" onClick={() => setAll(true)}>
          {t("+{n} lainnya", { n: files.length - VISIBLE_FILES })}
        </button>
      )}
    </div>
  );
}

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="ghost-icon sm"
      title={copied ? t("Tersalin") : t("Salin")}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {
          // clipboard unavailable
        }
      }}
    >
      {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
    </button>
  );
}

function CodeBlock({ language, value }: { language: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{language || "code"}</span>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            } catch {
              // ignore
            }
          }}
        >
          {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{value}</code>
      </pre>
    </div>
  );
}

const VISIBLE_STEPS = 3;

export function ToolSteps({ activities, live }: { activities: ToolActivity[]; live?: boolean }) {
  const [expandedAll, setExpandedAll] = useState(false);

  if (activities.length === 1) {
    return (
      <div className={`steps ${live ? "live" : ""}`}>
        <StepRow activity={activities[0]} single />
      </div>
    );
  }

  const summary = stepsSummary(activities);
  const hidden = activities.length - VISIBLE_STEPS;
  // Subagent rows stay visible (one row each), the other steps fold to the latest few
  const visible = expandedAll || hidden <= 0 ? activities : activities.filter((a, i) => i >= activities.length - VISIBLE_STEPS || a.name === SUBAGENT_TOOL);

  return (
    <div className={`steps ${live ? "live" : ""} ${expandedAll ? "expanded" : ""}`}>
      <button type="button" className="steps-toggle" onClick={() => setExpandedAll((v) => !v)} title={summary}>
        <IconChevronRight size={12} className={`caret ${expandedAll ? "down" : ""}`} />
        <span className="steps-summary">{summary}</span>
        <span className="steps-more">{expandedAll ? t("Sembunyikan") : hidden > 0 ? t("Lihat semua") : ""}</span>
      </button>
      <div className="steps-list">
        {visible.map((a, idx) => (
          <StepRow key={activities.length - visible.length + idx} activity={a} />
        ))}
      </div>
    </div>
  );
}

function StepRow({ activity, single }: { activity: ToolActivity; single?: boolean }) {
  if (activity.name === SUBAGENT_TOOL) return <SubagentRow activity={activity} />;
  // null = untouched: file changes start expanded so the diff is visible right away
  const [openState, setOpen] = useState<boolean | null>(null);
  const running = activity.status === "running";
  const diffs = activity.diffs?.length ? activity.diffs : undefined;
  const args = JSON.stringify(activity.args);
  const open = openState ?? Boolean(diffs);
  return (
    <div className={`step ${single ? "single" : ""} ${running ? "running" : "done"} ${open ? "open" : ""}`}>
      <button type="button" className="step-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="step-icon">
          {running ? (
            <span className="spinner" />
          ) : single ? (
            <IconCheckCircle size={14} className="step-done-icon" />
          ) : (
            <IconWrench size={13} className="step-done-icon" />
          )}
        </span>
        <span className="step-label" title={toolLabel(activity)}>
          {stepLabel(activity)}
        </span>
        {diffs && <DiffCounts {...diffTotals(diffs)} />}
        {!single && activity.durationMs !== undefined && (
          <span className="step-time">{formatDuration(activity.durationMs)}</span>
        )}
        <IconChevronRight size={13} className={`step-caret ${open ? "down" : ""}`} />
      </button>
      {open && diffs && (
        <div className="step-detail diff-detail">
          <DiffView diffs={diffs} />
        </div>
      )}
      {open && !diffs && (
        <div className="step-detail">
          <code className="step-args">{args.length > 1200 ? `${args.slice(0, 1200)}…` : args}</code>
          {activity.output ? (
            <pre className="step-out">{activity.output.slice(0, 4000)}</pre>
          ) : (
            <div className="step-out muted">{running ? t("Berjalan…") : t("(tanpa output)")}</div>
          )}
        </div>
      )}
    </div>
  );
}

/** A subagent: one row (title, steps so far, what it does now); opened it shows the task and its report. */
function SubagentRow({ activity }: { activity: ToolActivity }) {
  const [open, setOpen] = useState(false);
  const running = activity.status === "running";
  const sub = activity.sub;
  const task = typeof activity.args?.task === "string" ? activity.args.task : "";
  // The report without the "[Laporan subagen · …]" header line
  const report = (activity.output ?? "").replace(/^\[[^\]\n]*\]\n+/, "");
  const meta = [
    sub ? t("{n} langkah", { n: sub.steps }) : "",
    running && sub?.current ? sub.current : "",
    !running && activity.durationMs !== undefined ? formatDuration(activity.durationMs) : "",
  ].filter(Boolean);
  return (
    <div className={`step sub-step ${running ? "running" : "done"} ${open ? "open" : ""}`}>
      <button type="button" className="step-head" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
        <span className="step-icon">{running ? <span className="spinner" /> : <IconBot size={14} className="step-done-icon" />}</span>
        <span className="step-label" title={sub?.model ? t("Subagen · {model}", { model: sub.model }) : undefined}>
          {stepLabel(activity)}
        </span>
        {meta.length > 0 && <span className="step-time sub-meta">{meta.join(" · ")}</span>}
        <IconChevronRight size={13} className={`step-caret ${open ? "down" : ""}`} />
      </button>
      {open && (
        <div className="step-detail sub-detail">
          {task && (
            <>
              <div className="sub-label">{t("Tugas subagen")}</div>
              <pre className="step-out">{task.slice(0, 4000)}</pre>
            </>
          )}
          <div className="sub-label">{sub?.model ? t("Laporan · {model}", { model: sub.model }) : t("Laporan")}</div>
          {report ? <pre className="step-out">{report.slice(0, 12000)}</pre> : <div className="step-out muted">{running ? t("Berjalan…") : t("(tanpa output)")}</div>}
        </div>
      )}
    </div>
  );
}

/** "These files were also changed in another chat just before": a warning under the reply, with a link to that chat. */
function SharedFilesNote({ files, onOpenChat }: { files: SharedFileWarning[]; onOpenChat?: (id: string) => void }) {
  const shown = files.slice(0, 5);
  return (
    <div className="shared-files" role="note">
      <IconShieldAlert size={14} className="shared-files-icon" />
      <div className="shared-files-body">
        <div className="shared-files-title">
          {files.length === 1 ? t("File ini juga baru diubah di chat lain. Periksa supaya perubahan tidak saling menimpa.") : t("{n} file ini juga baru diubah di chat lain. Periksa supaya perubahan tidak saling menimpa.", { n: files.length })}
        </div>
        <ul>
          {shown.map((f) => (
            <li key={f.path}>
              <code>{f.path}</code>
              <span className="shared-files-sep">·</span>
              {onOpenChat ? (
                <button type="button" className="link-btn" onClick={() => onOpenChat(f.conversationId)}>
                  {f.title || t("Chat tanpa judul")}
                </button>
              ) : (
                <span>{f.title || t("Chat tanpa judul")}</span>
              )}
            </li>
          ))}
          {files.length > shown.length && <li className="muted">{t("+{n} lainnya", { n: files.length - shown.length })}</li>}
        </ul>
      </div>
    </div>
  );
}

export function WorkingIndicator({ label }: { label?: string }) {
  return (
    <div className="working" role="status">
      <span aria-hidden="true" className="working-mark">
        <span className="working-halo" />
        <span className="working-halo delay" />
        <span className="raffia-logo working-logo" />
      </span>
      <span className="working-text">{label ?? t("Sedang bekerja…")}</span>
    </div>
  );
}
