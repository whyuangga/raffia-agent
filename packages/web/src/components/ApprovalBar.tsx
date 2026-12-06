import { useState } from "react";
import type { ConfirmPrompt } from "../App";
import { t, tx, useLang } from "../i18n";
import { DiffView } from "./DiffView";
import { IconChevronRight, IconShieldAlert, IconShieldCheck } from "./icons";

interface Props {
  /** The approval the agent is waiting for (null = none right now) */
  prompt: ConfirmPrompt | null;
  /** "Approve all" is on for this reply: how many were approved since without asking (null = off) */
  autoApproved: number | null;
  /** The agent is still working on this reply */
  streaming: boolean;
  /** `remember`: "Always allow on <site>" (browser) — this one and later ones on that site go without asking */
  onAnswer: (id: string, approved: boolean, all?: boolean, remember?: boolean) => void;
  onCancelAuto: () => void;
}

/**
 * The agent's permission requests as one small bar above the chat box: Deny · Allow · Approve all.
 * "Approve all" allows this one and the rest of this reply's requests; the next message asks again.
 * While it's on, the bar turns into a small "Approved automatically · Cancel" line.
 */
export default function ApprovalBar({ prompt, autoApproved, streaming, onAnswer, onCancelAuto }: Props) {
  useLang();
  const [openFor, setOpenFor] = useState<string | null>(null);

  if (prompt) {
    const open = openFor === prompt.id;
    const files = prompt.diffs?.length ?? 0;
    const hasArgs = Object.keys(prompt.args ?? {}).length > 0;
    return (
      <div className="approval-bar" role="group" aria-live="polite" aria-label={t("Butuh izin")}>
        {open && (
          <div className="approval-detail">
            {files ? <DiffView diffs={prompt.diffs!} /> : <code>{JSON.stringify(prompt.args, null, 2)}</code>}
          </div>
        )}
        <div className="approval-row">
          <IconShieldAlert size={15} className="approval-icon" />
          <span className="approval-text" title={prompt.reason ?? `${prompt.tool} · ${prompt.action}`}>
            {prompt.reason ? (
              prompt.reason
            ) : (
              tx("Izinkan {tool} menjalankan {action}?", {
                tool: <strong>{prompt.tool}</strong>,
                action: <strong>{prompt.action}</strong>,
              })
            )}
          </span>
          {(files > 0 || hasArgs) && (
            <button
              type="button"
              className="approval-more"
              aria-expanded={open}
              onClick={() => setOpenFor(open ? null : prompt.id)}
            >
              <span>{files ? t("Lihat perubahan") : t("Detail")}</span>
              <IconChevronRight size={12} className={`sb-caret ${open ? "down" : ""}`} />
            </button>
          )}
          {prompt.yesNo ? (
            // "Pasang VLC? Ya / Tidak": one question, two plain answers
            <span className="approval-actions">
              <button type="button" className="btn-secondary sm" onClick={() => onAnswer(prompt.id, false)}>
                {t("Tidak")}
              </button>
              <button type="button" className="btn-primary sm approval-yes" onClick={() => onAnswer(prompt.id, true)}>
                {t("Ya")}
              </button>
            </span>
          ) : (
          <span className="approval-actions">
            <button type="button" className="btn-secondary sm" onClick={() => onAnswer(prompt.id, false)}>
              {t("Tolak")}
            </button>
            {prompt.remember && (
              <button
                type="button"
                className="btn-secondary sm approval-site"
                onClick={() => onAnswer(prompt.id, true, false, true)}
                title={t("Izinkan ini, dan jangan tanya lagi untuk aksi agent di {site} (bisa dihapus di Pengaturan → Plugin → Browser)", { site: prompt.remember })}
              >
                {t("Selalu izinkan di {site}", { site: prompt.remember })}
              </button>
            )}
            <button type="button" className="btn-secondary sm" onClick={() => onAnswer(prompt.id, true)}>
              {t("Izinkan")}
            </button>
            <button
              type="button"
              className="btn-primary sm"
              onClick={() => onAnswer(prompt.id, true, true)}
              title={t("Izinkan ini dan semua permintaan berikutnya sampai agent selesai menjawab pesan ini")}
            >
              {t("Setujui semua")}
            </button>
          </span>
          )}
        </div>
      </div>
    );
  }

  if (autoApproved !== null && streaming) {
    return (
      <div className="approval-bar auto" role="status">
        <div className="approval-row">
          <IconShieldCheck size={15} className="approval-icon" />
          <span className="approval-text">
            {t("Disetujui otomatis sampai agent selesai menjawab")}
            {autoApproved > 0 && <span className="approval-count"> · {t("{n} izin", { n: autoApproved })}</span>}
          </span>
          <button type="button" className="approval-more" onClick={onCancelAuto}>
            {t("Batalkan")}
          </button>
        </div>
      </div>
    );
  }
  return null;
}
