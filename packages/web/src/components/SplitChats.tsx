import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { AccessMode, ChatMessage, Conversation } from "@raffia/shared";
import { createConversation, getConversationMessages, streamChat } from "../api";
import { t } from "../i18n";
import { IconArrowUp, IconPlus, IconSquare, IconX } from "./icons";
import "./split-chats.css";

interface Props {
  /** Companion session IDs (1..3, so total open panes with main = 2..4) */
  paneIds: string[];
  mainId: string | null;
  conversations: Conversation[];
  folderId: string | null;
  model: string;
  providerId: string;
  accessMode: AccessMode;
  onChangePaneId: (index: number, nextId: string) => void;
  onClosePane: (index: number) => void;
  onAddPane: () => void;
  onPromoteToMain: (convId: string) => void;
  onConversationsChanged: () => void;
}

function CompanionColumn(p: {
  convId: string;
  conversations: Conversation[];
  folderId: string | null;
  model: string;
  providerId: string;
  accessMode: AccessMode;
  canAddMore: boolean;
  showAdd: boolean;
  onSelectConv: (id: string) => void;
  onAddPane: () => void;
  onPromote: () => void;
  onClose: () => void;
  onConversationsChanged: () => void;
}) {
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState("");
  const [streaming, setStreaming] = useState(false);
  const [liveReply, setLiveReply] = useState("");
  const abortRef = useRef<AbortController | null>(null);
  const endRef = useRef<HTMLDivElement>(null);

  const loadMsgs = useCallback(async () => {
    if (!p.convId || streaming) return;
    try {
      const rows = await getConversationMessages(p.convId);
      setMessages(rows.filter((m) => m.role === "user" || m.role === "assistant"));
    } catch {
      /* ignore */
    }
  }, [p.convId, streaming]);

  useEffect(() => {
    void loadMsgs();
    // Live-poll every 3s so sessions updated from scheduled runs, editor ACP, or another tab stay fresh (#18)
    const id = window.setInterval(() => void loadMsgs(), 3000);
    return () => window.clearInterval(id);
  }, [loadMsgs]);

  useEffect(() => {
    endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [messages.length, liveReply]);

  const send = async (e: FormEvent) => {
    e.preventDefault();
    const text = input.trim();
    if (!text || streaming || !p.model) return;
    setInput("");
    setStreaming(true);
    setLiveReply("");
    setMessages((prev) => [...prev, { role: "user", content: text }]);
    const ac = new AbortController();
    abortRef.current = ac;
    let acc = "";
    try {
      for await (const ev of streamChat({
        message: text,
        conversationId: p.convId || undefined,
        folderId: p.folderId,
        model: p.model,
        providerId: p.providerId,
        accessMode: p.accessMode,
        signal: ac.signal,
      })) {
        if (ev.type === "conversation" && ev.conversation?.id && ev.conversation.id !== p.convId) {
          p.onSelectConv(ev.conversation.id);
          p.onConversationsChanged();
        } else if (ev.type === "token" && ev.text) {
          acc += ev.text;
          setLiveReply(acc);
        } else if (ev.type === "error") {
          acc = acc ? `${acc}\n\n⚠️ ${ev.message}` : `⚠️ ${ev.message}`;
          setLiveReply(acc);
        }
      }
      if (acc) {
        setMessages((prev) => [...prev, { role: "assistant", content: acc }]);
      }
      p.onConversationsChanged();
    } catch {
      /* aborted or failed */
    } finally {
      setLiveReply("");
      setStreaming(false);
      abortRef.current = null;
      void loadMsgs();
    }
  };

  const makeNewHere = async () => {
    try {
      const c = await createConversation(p.folderId, t("Percakapan baru"));
      p.onConversationsChanged();
      p.onSelectConv(c.id);
    } catch {
      /* ignore */
    }
  };

  return (
    <section className="split-pane" aria-label={t("Panel chat berdampingan")}>
      <header className="split-head">
        <select
          className="split-select"
          value={p.convId}
          aria-label={t("Pilih sesi")}
          onChange={(e) => {
            if (e.target.value === "__new__") void makeNewHere();
            else p.onSelectConv(e.target.value);
          }}
        >
          {!p.convId && <option value="">{t("— Sesi baru —")}</option>}
          <option value="__new__">{t("+ Buat sesi baru")}</option>
          {p.conversations.map((c) => (
            <option key={c.id} value={c.id}>
              {c.title}
            </option>
          ))}
        </select>
        {p.convId && (
          <button
            type="button"
            className="btn-secondary"
            style={{ padding: "3px 7px", fontSize: 11.5 }}
            title={t("Pindahkan ke panel utama")}
            onClick={p.onPromote}
          >
            {t("Utama")}
          </button>
        )}
        {p.showAdd && p.canAddMore && (
          <button type="button" className="ghost-icon" title={t("Tambah panel chat (maks 4)")} onClick={p.onAddPane}>
            <IconPlus size={14} />
          </button>
        )}
        <button type="button" className="ghost-icon" title={t("Tutup panel ini")} onClick={p.onClose}>
          <IconX size={14} />
        </button>
      </header>

      <div className="split-msgs">
        {messages.length === 0 && !liveReply ? (
          <div className="faint-text" style={{ margin: "auto", textAlign: "center", fontSize: 12.5 }}>
            {t("Pilih sesi di atas atau kirim pesan di bawah untuk jalan berdampingan.")}
          </div>
        ) : (
          messages.map((m, idx) => (
            <div key={idx} className={`split-msg ${m.role === "user" ? "user" : "assistant"}`}>
              {m.content}
            </div>
          ))
        )}
        {liveReply && <div className="split-msg assistant">{liveReply}</div>}
        <div ref={endRef} />
      </div>

      <form className="split-form" onSubmit={send}>
        <input
          className="split-input"
          value={input}
          placeholder={t("Kirim pesan di panel ini…")}
          onChange={(e) => setInput(e.target.value)}
        />
        {streaming ? (
          <button type="button" className="ghost-icon" title={t("Hentikan")} onClick={() => abortRef.current?.abort()}>
            <IconSquare size={14} />
          </button>
        ) : (
          <button type="submit" className="btn-primary" disabled={!input.trim() || !p.model} style={{ padding: "6px 9px" }}>
            <IconArrowUp size={13} />
          </button>
        )}
      </form>
    </section>
  );
}

export default function SplitChats(p: Props) {
  const canAddMore = p.paneIds.length < 3; // 1 main + up to 3 companions = 2..4 chats side-by-side
  return (
    <div className="split-chats-wrap">
      {p.paneIds.map((cid, idx) => (
        <CompanionColumn
          key={`${idx}-${cid}`}
          convId={cid}
          conversations={p.conversations.filter((c) => c.id !== p.mainId)}
          folderId={p.folderId}
          model={p.model}
          providerId={p.providerId}
          accessMode={p.accessMode}
          canAddMore={canAddMore}
          showAdd={idx === p.paneIds.length - 1}
          onSelectConv={(next) => p.onChangePaneId(idx, next)}
          onAddPane={p.onAddPane}
          onPromote={() => cid && p.onPromoteToMain(cid)}
          onClose={() => p.onClosePane(idx)}
          onConversationsChanged={p.onConversationsChanged}
        />
      ))}
    </div>
  );
}
