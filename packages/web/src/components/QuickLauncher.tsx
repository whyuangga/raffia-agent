import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import type { Conversation, ScheduledTask } from "@raffia/shared";
import { listConversations, listSchedules, streamChat } from "../api";
import { desktopBridge } from "../desktop";
import { t } from "../i18n";
import { loadAccessMode } from "./AccessMode";
import { IconArrowUp, IconClock, IconMessage, IconX } from "./icons";
import "./quick-launcher.css";

interface Props {
  /** Standalone floating Electron window (`?launcher=1`) */
  standalone?: boolean;
  runningIds?: string[];
  conversations?: Conversation[];
  model?: string;
  providerId?: string;
  folderId?: string | null;
  onStartTask?: (prompt: string) => void;
  onOpenConversation?: (id: string) => void;
  onClose: () => void;
}

export default function QuickLauncher(p: Props) {
  const [text, setText] = useState("");
  const [convs, setConvs] = useState<Conversation[]>(p.conversations ?? []);
  const [schedules, setSchedules] = useState<ScheduledTask[]>([]);
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const refresh = useCallback(async () => {
    try {
      const [cs, ss] = await Promise.all([
        p.conversations ? Promise.resolve(p.conversations) : listConversations(null),
        listSchedules().catch(() => []),
      ]);
      setConvs(cs);
      setSchedules(ss);
    } catch {
      /* ignore */
    }
  }, [p.conversations]);

  useEffect(() => {
    void refresh();
    inputRef.current?.focus();
  }, [refresh]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (p.standalone) void desktopBridge()?.launcher?.hide();
        p.onClose();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [p]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const prompt = text.trim();
    if (!prompt || busy) return;
    if (!p.standalone && p.onStartTask) {
      p.onStartTask(prompt);
      p.onClose();
      return;
    }
    // Standalone Electron floating launcher: hand the task to the main window via IPC so the stream never aborts on hide
    setBusy(true);
    try {
      const launcher = desktopBridge()?.launcher;
      if (launcher?.startTask) {
        const started = await launcher.startTask(prompt);
        if (started) {
          setBusy(false);
          setText("");
          return;
        }
      }
      // Browser fallback (`/?launcher=1` opened directly in a tab without Electron IPC): navigate main hash once complete
      let createdId = "";
      for await (const ev of streamChat({
        message: prompt,
        model: p.model || "",
        providerId: p.providerId || undefined,
        folderId: p.folderId ?? null,
        accessMode: loadAccessMode(),
      })) {
        if (ev.type === "conversation" && ev.conversation?.id && !createdId) {
          createdId = ev.conversation.id;
        }
      }
      if (createdId) {
        if (launcher?.openConversation) void launcher.openConversation(createdId);
        else window.location.assign(`/#/s/${createdId}`);
      } else {
        void launcher?.openConversation();
      }
    } catch {
      void desktopBridge()?.launcher?.openConversation();
    }
    setBusy(false);
    setText("");
  };

  const openSession = (id: string) => {
    if (p.standalone) {
      void desktopBridge()?.launcher?.openConversation(id);
      return;
    }
    p.onOpenConversation?.(id);
    p.onClose();
  };

  const runningSet = new Set(p.runningIds ?? []);
  const runningSchedules = schedules.filter((s) => s.lastStatus === "running");
  const runningConvs = convs.filter((c) => runningSet.has(c.id));
  const recentConvs = convs.filter((c) => !runningSet.has(c.id)).slice(0, 5);

  const box = (
    <div className="ql-box" role="dialog" aria-modal="true" aria-label={t("Peluncur cepat")} onMouseDown={(e) => e.stopPropagation()}>
      <form className="ql-input-row" onSubmit={submit}>
        <input
          ref={inputRef}
          className="ql-input"
          value={text}
          placeholder={t("Mulai tugas baru dari mana saja… (Enter untuk mulai)")}
          onChange={(e) => setText(e.target.value)}
        />
        <button type="submit" className="btn-primary" disabled={!text.trim() || busy} style={{ padding: "5px 10px" }}>
          <IconArrowUp size={14} />
        </button>
        <button
          type="button"
          className="ghost-icon"
          aria-label={t("Tutup")}
          onClick={() => {
            if (p.standalone) void desktopBridge()?.launcher?.hide();
            p.onClose();
          }}
        >
          <IconX size={15} />
        </button>
      </form>

      <div className="ql-body">
        {(runningConvs.length > 0 || runningSchedules.length > 0) && (
          <div>
            <div className="ql-sec-title">{t("Sedang berjalan")}</div>
            {runningConvs.map((c) => (
              <button key={c.id} type="button" className="ql-item" onClick={() => openSession(c.id)}>
                <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <span className="ql-dot" />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.title}</span>
                </span>
                <span className="faint-text" style={{ fontSize: 11.5 }}>
                  {t("Buka")}
                </span>
              </button>
            ))}
            {runningSchedules.map((s) => (
              <button
                key={s.id}
                type="button"
                className="ql-item"
                onClick={() => s.lastConversationId && openSession(s.lastConversationId)}
              >
                <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <IconClock size={14} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{s.name}</span>
                </span>
                <span className="faint-text" style={{ fontSize: 11.5 }}>
                  {t("Jadwal jalan")}
                </span>
              </button>
            ))}
          </div>
        )}

        <div>
          <div className="ql-sec-title">{t("Sesi terakhir")}</div>
          {recentConvs.length === 0 ? (
            <div className="faint-text" style={{ padding: "8px 6px", fontSize: 12.5 }}>
              {t("Belum ada sesi — ketik perintah di atas untuk memulai.")}
            </div>
          ) : (
            recentConvs.map((c) => (
              <button key={c.id} type="button" className="ql-item" onClick={() => openSession(c.id)}>
                <span style={{ display: "flex", alignItems: "center", gap: 8, minWidth: 0 }}>
                  <IconMessage size={14} />
                  <span style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}>{c.title}</span>
                </span>
                <span className="faint-text" style={{ fontSize: 11.5 }}>
                  {t("Buka")}
                </span>
              </button>
            ))
          )}
        </div>
      </div>

      <div className="ql-foot">
        <span>{t("Pintasan global: Ctrl+Shift+Space (bisa diubah di Settings → Pintasan)")}</span>
        <span>Esc</span>
      </div>
    </div>
  );

  if (p.standalone) {
    return <div className="ql-standalone">{box}</div>;
  }
  return (
    <div className="ql-backdrop" onMouseDown={p.onClose}>
      {box}
    </div>
  );
}
