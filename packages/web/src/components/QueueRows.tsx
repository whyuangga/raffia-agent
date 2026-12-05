import type { QueuedMessage } from "../queue";
import { queuePreview } from "../queue";
import { t, useLang } from "../i18n";
import { IconClock, IconPaperclip, IconPencil, IconPlay, IconSteer, IconX } from "./icons";

interface Props {
  items: QueuedMessage[];
  /** Steering messages handed to the agent, not read yet (it reads them before its next step) */
  steering: string[];
  /** Stopped: the queue waits for "Kirim" instead of going out by itself */
  held: boolean;
  streaming: boolean;
  onEdit: (id: string) => void;
  onRemove: (id: string) => void;
  onSteer: (id: string) => void;
  onResume: () => void;
}

/** Small rows above the chat box: messages waiting for the reply to end ("Antre") and steering on its way. */
export default function QueueRows(p: Props) {
  useLang();
  if (!p.items.length && !p.steering.length) return null;
  return (
    <div className="queue-rows" role="list" aria-label={t("Antrean pesan")}>
      {p.steering.map((text, i) => (
        <div className="queue-row steering" role="listitem" key={`s${i}-${text.slice(0, 20)}`}>
          <IconSteer size={13} className="queue-icon" />
          <span className="queue-label">{t("Diselipkan")}</span>
          <span className="queue-text" title={text}>
            {queuePreview({ id: "", text, attachments: [] })}
          </span>
          <span className="queue-hint">{t("dibaca di langkah berikutnya")}</span>
        </div>
      ))}
      {p.items.map((m) => (
        <div className="queue-row" role="listitem" key={m.id}>
          <IconClock size={13} className="queue-icon" />
          <span className="queue-label">{t("Antre")}</span>
          <span className="queue-text" title={m.text}>
            {queuePreview(m)}
          </span>
          {m.attachments.length > 0 && (
            <span className="queue-att" title={m.attachments.map((a) => a.name).join(", ")}>
              <IconPaperclip size={11} />
              {m.attachments.length}
            </span>
          )}
          <span className="queue-actions">
            <button type="button" className="ghost-icon xs" onClick={() => p.onEdit(m.id)} title={t("Edit")} aria-label={t("Edit")}>
              <IconPencil size={13} />
            </button>
            <button type="button" className="ghost-icon xs" onClick={() => p.onRemove(m.id)} title={t("Hapus")} aria-label={t("Hapus")}>
              <IconX size={13} />
            </button>
            {p.streaming && (
              <button
                type="button"
                className="ghost-icon xs queue-steer"
                onClick={() => p.onSteer(m.id)}
                disabled={m.attachments.length > 0}
                title={m.attachments.length > 0 ? t("Pesan berlampiran tidak bisa diselipkan, tunggu giliran antrean") : t("Arahkan sekarang")}
                aria-label={t("Arahkan sekarang")}
              >
                <IconSteer size={13} />
              </button>
            )}
          </span>
        </div>
      ))}
      {p.held && p.items.length > 0 && (
        <div className="queue-held" role="status">
          <span>{t("Antrean ditahan. Tekan Kirim untuk lanjut.")}</span>
          <button type="button" className="queue-resume" onClick={p.onResume}>
            <IconPlay size={12} />
            {t("Kirim")}
          </button>
        </div>
      )}
    </div>
  );
}
