import { useEffect, useRef, useState } from "react";
import type { CheckState } from "../check";
import { formatWorked } from "../steps";
import { t } from "../i18n";
import { IconCheckCircle, IconChevronDown, IconChevronRight, IconInfo, IconRefresh, IconXCircle } from "./icons";

/** Result of "Cek sekarang" under the reply it checked: running · passed · failed (sent to the agent) · nothing to run */
export default function CheckRow({ state, onCancel, onRetry }: { state: CheckState; onCancel: () => void; onRetry?: () => void }) {
  const [open, setOpen] = useState(false);
  const outputRef = useRef<HTMLPreElement>(null);
  // The opened output sits under the last reply: bring it into view
  useEffect(() => {
    if (open) outputRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [open]);

  if (state.phase === "running") {
    return (
      <div className="check-row running" role="status">
        <span className="spinner" aria-hidden />
        <span className="check-title">{t("Menjalankan tes proyek…")}</span>
        <button type="button" className="check-link" onClick={onCancel}>
          {t("Batalkan")}
        </button>
      </div>
    );
  }
  if (state.phase === "none") {
    return (
      <div className="check-row none" role="status">
        <IconInfo size={14} />
        <span className="check-title">{t("Raffia belum menemukan perintah tes di proyek ini. Isi sendiri lewat menu ⋯ workspace → Perintah tes.")}</span>
      </div>
    );
  }
  if (state.phase === "error") {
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

  const r = state.result;
  const sentNote =
    state.sent === "sent" ? t("dikirim ke agent untuk diperbaiki") : state.sent === "queued" ? t("masuk antrean untuk agent") : null;
  return (
    <div className={`check-block ${r.ok ? "passed" : "failed"}`}>
      <div className="check-row" role="status">
        {r.ok ? <IconCheckCircle size={14} /> : <IconXCircle size={14} />}
        <span className="check-title">{r.ok ? t("Tes lulus") : r.timedOut ? t("Tes dihentikan (lebih dari 10 menit)") : t("Tes gagal")}</span>
        <code className="check-cmd" title={r.source === "custom" ? t("Perintah tes workspace ini") : t("Ditebak otomatis dari file proyek")}>
          {r.command}
        </code>
        {!r.ok && r.exitCode !== null && <span className="check-meta">{t("kode {code}", { code: r.exitCode })}</span>}
        <span className="check-meta">{formatWorked(r.durationMs)}</span>
        {sentNote && <span className="check-meta sent">· {sentNote}</span>}
        {r.output && (
          <button type="button" className="check-link" aria-expanded={open} onClick={() => setOpen((v) => !v)}>
            {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
            {open ? t("Sembunyikan output") : t("Lihat output")}
          </button>
        )}
      </div>
      {open && r.output && <pre className="check-output" ref={outputRef}>{r.output}</pre>}
    </div>
  );
}
