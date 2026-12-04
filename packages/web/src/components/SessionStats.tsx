import type { ConversationUsage } from "@raffia/shared";
import { formatTokens } from "../format";
import { t } from "../i18n";
import { IconDatabase, IconGauge } from "./icons";

interface Props {
  /** Messages the user sent in this session */
  turns: number;
  /** Tool steps the agent took in this session */
  steps: number;
  /** Token totals of this session (absent until the first reply) */
  usage?: ConversationUsage;
}

/** Cache hit share in percent; null when the provider never said how much it cached. */
export function cacheHitPct(u?: ConversationUsage): number | null {
  if (!u || u.cacheBase <= 0) return null;
  return Math.round((u.cached / u.cacheBase) * 100);
}

/**
 * The row under the chat box (left of the context ring): activity of the session and the tokens it used.
 * "3 pesan · 11 langkah · 120 tok/s   ·   226K token · Cache 68%". Parts the session doesn't have yet stay hidden.
 */
export default function SessionStats({ turns, steps, usage }: Props) {
  const total = usage ? usage.input + usage.output : 0;
  const cache = cacheHitPct(usage);
  if (turns === 0 && total === 0) return null;
  const approx = usage?.estimated ? "~" : "";
  const tokensTitle = usage
    ? t("Masuk {input} · keluar {output} · {calls} panggilan model", {
        input: formatTokens(usage.input),
        output: formatTokens(usage.output),
        calls: usage.calls,
      }) + (usage.estimated ? `\n${t("Sebagian angka perkiraan: provider ini tidak melaporkan jumlah token.")}` : "")
    : "";

  return (
    <div className="session-stats">
      {turns > 0 && (
        <span className="stat-group" title={t("Pesan yang kamu kirim dan langkah tool Raffia di sesi ini")}>
          <IconGauge size={14} />
          <span>{t("{n} pesan", { n: turns })}</span>
          <span className="stat-sep">·</span>
          <span>{t("{n} langkah", { n: steps })}</span>
          {usage?.tps !== undefined && (
            <span className="stat-extra" title={t("Kecepatan jawaban terakhir")}>
              <span className="stat-sep">·</span>
              {usage.tps} tok/s
            </span>
          )}
        </span>
      )}
      {total > 0 && (
        <span className="stat-group" title={tokensTitle}>
          <IconDatabase size={14} />
          <span>{t("{n} token", { n: `${approx}${formatTokens(total)}` })}</span>
          {cache !== null && (
            <span className="stat-extra" title={t("Bagian masukan yang diambil dari cache provider: lebih cepat dan biasanya lebih murah")}>
              <span className="stat-sep">·</span>
              {t("Cache {n}%", { n: cache })}
            </span>
          )}
        </span>
      )}
    </div>
  );
}
