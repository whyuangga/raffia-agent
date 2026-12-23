import { useEffect, useRef, useState } from "react";
import type { TurnCheckItem, TurnChecks } from "@raffia/shared";
import type { CheckState } from "../check";
import { formatWorked } from "../steps";
import { t } from "../i18n";
import { IconCheckCircle, IconChevronDown, IconChevronRight, IconCircle, IconFlask, IconInfo, IconRefresh, IconWrench, IconXCircle } from "./icons";
import "./check-card.css";

interface Props {
  state?: CheckState;
  checks?: TurnChecks;
  onCancel?: () => void;
  onRetry?: () => void;
  onRunCheck?: () => void;
  onFixCheck?: (item: TurnCheckItem) => void;
}

/**
 * Verification summary card (#29) + manual "Cek sekarang" status under a file-changing reply:
 * shows every build/test command run, its pass/fail/unchecked status, and marks checks stale when files changed afterwards.
 */
export default function CheckRow({ state, checks, onCancel, onRetry, onRunCheck, onFixCheck }: Props) {
  const [openIdx, setOpenIdx] = useState<number | null>(null);
  const outputRef = useRef<HTMLPreElement>(null);
  useEffect(() => {
    if (openIdx !== null) outputRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [openIdx]);

  if (state?.phase === "running") {
    return (
      <div className="check-row running" role="status">
        <span className="spinner" aria-hidden />
        <span className="check-title">{t("Menjalankan tes proyek…")}</span>
        {onCancel && (
          <button type="button" className="check-link" onClick={onCancel}>
            {t("Batalkan")}
          </button>
        )}
      </div>
    );
  }
  if (state?.phase === "none") {
    return (
      <div className="check-row none" role="status">
        <IconInfo size={14} />
        <span className="check-title">{t("Raffia belum menemukan perintah tes di proyek ini. Isi sendiri lewat menu ⋯ workspace → Perintah tes.")}</span>
      </div>
    );
  }
  if (state?.phase === "error") {
    return (
      <div className="check-row failed" role="alert">
        <IconXCircle size={14} />
        <span className="check-title">{t("Tes tidak bisa dijalankan: {message}", { message: state.message })}</span>
        {onRetry && (
          <button type="button" className="check-link" onClick={onRetry}>
            <IconRefresh size={12} />
            {t("Coba lagi")}
          </button>
        )}
      </div>
    );
  }

  // Merge manual CheckState ("done") with TurnChecks (#29) so there is a single unified card
  const items: TurnCheckItem[] = [];
  if (checks?.items?.length) {
    for (const it of checks.items) {
      if (state?.phase === "done" && it.status === "unchecked") continue;
      items.push(it);
    }
  }
  if (state?.phase === "done") {
    const r = state.result;
    const already = items.some((x) => !x.stale && x.origin === "manual" && x.command === r.command && (x.status === "passed") === r.ok);
    if (!already) {
      items.push({
        command: r.command,
        status: r.ok ? "passed" : "failed",
        exitCode: r.exitCode,
        durationMs: r.durationMs,
        ...(r.output ? { output: r.output } : {}),
        origin: "manual",
      });
    }
  }

  if (!items.length) return null;

  const sentNote =
    state?.phase === "done"
      ? state.sent === "sent"
        ? t("dikirim ke agent untuk diperbaiki")
        : state.sent === "queued"
          ? t("masuk antrean untuk agent")
          : null
      : null;

  const fresh = items.filter((i) => !i.stale && i.status !== "unchecked");
  const anyFailed = fresh.some((i) => i.status === "failed");
  const allPassed = fresh.length > 0 && fresh.every((i) => i.status === "passed");
  const allStale = fresh.length === 0 && items.some((i) => i.stale);
  const lastFailed = [...fresh].reverse().find((i) => i.status === "failed");
  const canRun = Boolean(onRunCheck && (!allPassed || allStale));

  return (
    <div className="check-card" role="region" aria-label={t("Kartu hasil cek")}>
      <div className="check-card-head">
        <IconFlask size={13} />
        <span>{t("Hasil cek")}</span>
        {anyFailed ? (
          <span className="check-pill bad">{t("Gagal")}</span>
        ) : allPassed ? (
          <span className="check-pill ok">{t("Lulus")}</span>
        ) : allStale ? (
          <span className="check-pill stale">{t("Sudah tidak berlaku")}</span>
        ) : (
          <span className="check-pill">{t("Belum dicek")}</span>
        )}
        {sentNote && <span className="check-meta sent">· {sentNote}</span>}
        <span className="check-card-actions">
          {lastFailed && onFixCheck && !sentNote && (
            <button type="button" className="check-link" onClick={() => onFixCheck(lastFailed)}>
              <IconWrench size={12} />
              {t("Minta perbaiki")}
            </button>
          )}
          {canRun && (
            <button type="button" className="check-link" onClick={onRunCheck}>
              <IconRefresh size={12} />
              {t("Jalankan cek")}
            </button>
          )}
        </span>
      </div>

      <div className="check-card-list">
        {items.map((it, idx) => {
          const isOpen = openIdx === idx;
          return (
            <div key={idx} className={`check-item ${it.status} ${it.stale ? "is-stale" : ""}`}>
              <div className="check-item-row">
                <span className="check-icon">
                  {it.status === "passed" ? (
                    <IconCheckCircle size={14} />
                  ) : it.status === "failed" ? (
                    <IconXCircle size={14} />
                  ) : (
                    <IconCircle size={13} />
                  )}
                </span>
                <span className="check-title">
                  {it.status === "passed" ? t("Lulus") : it.status === "failed" ? t("Gagal") : t("Belum dicek")}
                </span>
                {it.command ? (
                  <code className="check-cmd">{it.command}</code>
                ) : (
                  <span className="check-meta">{t("Belum ada perintah build/tes dijalankan")}</span>
                )}
                {it.origin === "auto" && <span className="check-pill">{t("Otomatis")}</span>}
                {it.stale && (
                  <span className="check-pill stale" title={t("File diubah lagi setelah perintah ini dijalankan")}>
                    {t("Sudah tidak berlaku · file diubah lagi")}
                  </span>
                )}
                {it.status === "failed" && typeof it.exitCode === "number" && (
                  <span className="check-meta">{t("kode {code}", { code: it.exitCode })}</span>
                )}
                {typeof it.durationMs === "number" && <span className="check-meta">{formatWorked(it.durationMs)}</span>}
                {it.output && (
                  <button
                    type="button"
                    className="check-link"
                    aria-expanded={isOpen}
                    onClick={() => setOpenIdx(isOpen ? null : idx)}
                  >
                    {isOpen ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                    {isOpen ? t("Sembunyikan output") : t("Lihat output")}
                  </button>
                )}
              </div>
              {isOpen && it.output && (
                <pre className="check-output" ref={outputRef}>
                  {it.output}
                </pre>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
