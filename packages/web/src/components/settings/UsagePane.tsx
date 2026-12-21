import { useEffect, useState } from "react";
import type { UsageReport } from "@raffia/shared";
import { getUsage } from "../../api";
import { formatTokens } from "../../format";
import { Seg } from "./BuiltinSettings";
import { locale, t } from "../../i18n";
import "./usage.css";

type Range = "7" | "30" | "90";

/** "12 Des" */
function dayLabel(day: string): string {
  const [y, m, d] = day.split("-").map(Number);
  return new Date(y, m - 1, d).toLocaleDateString(locale(), { day: "numeric", month: "short" });
}

const pct = (part: number, whole: number) => (whole > 0 ? `${Math.round((part / whole) * 100)}%` : "–");

/** Settings → Pemakaian: tokens per day and per model (every chat, subagent, summary and scheduled task). */
export default function UsagePane() {
  const [range, setRange] = useState<Range>("30");
  const [report, setReport] = useState<UsageReport | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setError(null);
    getUsage(Number(range))
      .then((r) => live && setReport(r))
      .catch((e: Error) => live && setError(e.message));
    return () => {
      live = false;
    };
  }, [range]);

  const max = Math.max(1, ...(report?.days ?? []).map((d) => d.input + d.output));
  const total = report?.total;
  const estimated = report?.models.some((m) => m.estimated);

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>{t("Pemakaian")}</h2>
        <p>{t("Token yang dipakai semua chat, subagen, ringkasan, dan tugas terjadwal, per hari dan per model. Biaya tidak dihitung karena harga tiap provider berbeda.")}</p>
      </header>
      <Seg
        value={range}
        options={[
          ["7", t("7 hari")],
          ["30", t("30 hari")],
          ["90", t("90 hari")],
        ]}
        onChange={setRange}
      />
      {error && <div className="pane-notice err">{error}</div>}
      {report && total && (
        <>
          <section className="pane-card usage-totals">
            <div>
              <strong>{formatTokens(total.input)}</strong>
              <small>{t("token masuk")}</small>
            </div>
            <div>
              <strong>{formatTokens(total.output)}</strong>
              <small>{t("token keluar")}</small>
            </div>
            <div>
              <strong>{total.calls.toLocaleString(locale())}</strong>
              <small>{t("panggilan model")}</small>
            </div>
            <div>
              <strong>{pct(total.cached, total.cacheBase)}</strong>
              <small>{t("dari cache")}</small>
            </div>
          </section>

          <section className="pane-card">
            <div className="pane-card-title">{t("Per hari")}</div>
            <div className="usage-chart" role="img" aria-label={t("Token per hari")}>
              {report.days.map((d) => (
                <div
                  key={d.day}
                  className="usage-bar"
                  title={`${dayLabel(d.day)} · ${t("{a} masuk, {b} keluar", { a: formatTokens(d.input), b: formatTokens(d.output) })} · ${t("{n} panggilan", { n: d.calls })}`}
                >
                  <span className="usage-bar-in" style={{ height: `${(d.input / max) * 100}%` }} />
                  <span className="usage-bar-out" style={{ height: `${(d.output / max) * 100}%` }} />
                </div>
              ))}
            </div>
            <div className="usage-axis">
              <span>{dayLabel(report.days[0].day)}</span>
              <span className="usage-legend">
                <i className="usage-dot in" />
                {t("masuk")} <i className="usage-dot out" />
                {t("keluar")}
              </span>
              <span>{t("Hari ini")}</span>
            </div>
          </section>

          <section className="pane-card">
            <div className="pane-card-title">{t("Per model")}</div>
            {report.models.length === 0 ? (
              <div className="pane-card-sub">{t("Belum ada pemakaian di rentang ini. Pemakaian dicatat mulai versi ini.")}</div>
            ) : (
              <div className="usage-table-wrap">
                <table className="usage-table">
                  <thead>
                    <tr>
                      <th>{t("Model")}</th>
                      <th>{t("Masuk")}</th>
                      <th>{t("Keluar")}</th>
                      <th>{t("Panggilan")}</th>
                      <th>{t("Cache")}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {report.models.map((m) => (
                      <tr key={`${m.providerId}/${m.model}`}>
                        <td>
                          <div className="usage-model">{m.model}{m.estimated ? " *" : ""}</div>
                          {(m.providerName || m.providerId) && <small>{m.providerName || m.providerId}</small>}
                        </td>
                        <td>{formatTokens(m.input)}</td>
                        <td>{formatTokens(m.output)}</td>
                        <td>{m.calls.toLocaleString(locale())}</td>
                        <td>{pct(m.cached, m.cacheBase)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            {estimated && <div className="pane-card-sub">{t("* Sebagian angka perkiraan: provider tidak mengirim jumlah token.")}</div>}
          </section>
        </>
      )}
    </div>
  );
}
