import type { GoalState } from "@raffia/shared";
import { t } from "../i18n";
import { IconCheckCircle, IconPause, IconPlay, IconTarget, IconX } from "./icons";

interface Props {
  goal: GoalState;
  /** The checker is reading the latest round */
  checking?: boolean;
  /** Why it paused (limit reached, stopped, checker failed) */
  note?: string;
  /** The agent is working on this session right now */
  busy: boolean;
  /** A next round is about to be sent */
  queued: boolean;
  onContinue: () => void;
  onStop: () => void;
}

/** /goal: the bar above the chat box while a session works toward a goal */
export default function GoalBar({ goal, checking, note, busy, queued, onContinue, onStop }: Props) {
  const rounds = t("putaran {n}/{max}", { n: Math.min(goal.rounds + (busy && !checking ? 1 : 0), goal.maxRounds), max: goal.maxRounds });
  let icon = <IconTarget size={12} />;
  let text: string;
  if (goal.status === "done") {
    icon = <IconCheckCircle size={12} />;
    text = goal.verdict ? t("Target tercapai: {why}", { why: goal.verdict }) : t("Target tercapai");
  } else if (goal.status === "paused" || goal.status === "stopped") {
    icon = <IconPause size={12} />;
    text = t("Target dijeda: {why}", { why: note || goal.verdict || t("dihentikan") });
  } else if (checking) {
    text = goal.check ? t("Pemeriksa menjalankan tes dan menilai hasilnya… ({rounds})", { rounds }) : t("Pemeriksa sedang menilai hasilnya… ({rounds})", { rounds });
  } else {
    text = `${goal.text} · ${rounds}`;
  }
  // A running goal with nothing on the way (the app was closed, another chat was open): it can go on from here
  const stalled = goal.status === "running" && !busy && !checking && !queued;
  const canContinue = goal.status === "paused" || goal.status === "stopped" || stalled;
  return (
    <div className="undo-bar goal-bar" role="status" title={goal.text}>
      <span aria-hidden>{icon}</span>
      <span className="undo-bar-text">{text}</span>
      {canContinue && (
        <button type="button" className="undo-bar-btn" onClick={onContinue} disabled={busy} title={t("Lanjutkan dari progres yang tersimpan")}>
          <IconPlay size={11} /> {t("Lanjutkan")}
        </button>
      )}
      <button
        type="button"
        className="ghost-icon xs"
        onClick={onStop}
        aria-label={goal.status === "done" ? t("Tutup") : t("Hentikan target")}
        title={goal.status === "done" ? t("Tutup") : t("Hentikan target (jawaban yang sedang ditulis tetap jalan)")}
      >
        <IconX size={13} />
      </button>
    </div>
  );
}
