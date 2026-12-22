import { useEffect, useMemo, useState } from "react";
import type { ChatSearchHit } from "@raffia/shared";
import { searchChats } from "../api";
import { t } from "../i18n";
import { formatRelative } from "../format";
import { groupHits, hitWords, markPieces } from "../searchHits";
import "./search-hits.css";

interface Props {
  query: string;
  activeId: string | null;
  now: number;
  /** Open the session and find the words in it */
  onOpen: (conversationId: string, query: string) => void;
}

/** Sidebar search: the sessions whose messages have the words (loaded with a short pause while typing). */
export default function SearchHits({ query, activeId, now, onOpen }: Props) {
  const [hits, setHits] = useState<ChatSearchHit[] | null>(null);
  const [loading, setLoading] = useState(false);
  const q = query.trim();

  useEffect(() => {
    if (q.length < 2) {
      setHits(null);
      return;
    }
    const ac = new AbortController();
    setLoading(true);
    const timer = setTimeout(() => {
      searchChats(q, ac.signal)
        .then((r) => setHits(r.hits))
        .catch(() => {
          if (!ac.signal.aborted) setHits([]);
        })
        .finally(() => {
          if (!ac.signal.aborted) setLoading(false);
        });
    }, 250);
    return () => {
      clearTimeout(timer);
      ac.abort();
    };
  }, [q]);

  const rows = useMemo(() => groupHits(hits ?? []), [hits]);
  const words = useMemo(() => hitWords(q), [q]);
  if (q.length < 2) return null;

  return (
    <div className="sb-hits" aria-live="polite">
      <div className="sb-hits-head">{t("Di isi percakapan")}</div>
      {loading && hits === null && <div className="sb-empty">{t("Mencari…")}</div>}
      {hits !== null && rows.length === 0 && <div className="sb-empty">{t("Tidak ada pesan yang cocok.")}</div>}
      {rows.map(({ hit, more }) => (
        <button
          type="button"
          key={hit.conversationId}
          className={`sb-hit ${hit.conversationId === activeId ? "active" : ""}`}
          onClick={() => onOpen(hit.conversationId, q)}
          title={hit.title}
        >
          <span className="sb-hit-top">
            <span className="sb-hit-title">{hit.title}</span>
            <span className="sb-time">{formatRelative(hit.createdAt, now)}</span>
          </span>
          <span className="sb-hit-snippet">
            {hit.role === "user" ? <span className="sb-hit-who">{t("Kamu:")} </span> : null}
            {markPieces(hit.snippet, words).map((p, i) => (p.hit ? <mark key={i}>{p.text}</mark> : <span key={i}>{p.text}</span>))}
          </span>
          {more > 0 && <span className="sb-hit-more">{t("+{n} pesan lain", { n: more })}</span>}
        </button>
      ))}
    </div>
  );
}
