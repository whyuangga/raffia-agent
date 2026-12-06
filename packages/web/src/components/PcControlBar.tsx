import { t, useLang } from "../i18n";
import { IconMonitor } from "./icons";

interface Props {
  /** The reply is operating an app on the PC right now */
  active: boolean;
  /** The desktop app on Windows: the stop shortcut works there */
  shortcut: boolean;
  onStop: () => void;
}

/**
 * Kendali PC: "Agent mengendalikan PC · Stop" above the chat box while a reply clicks / types in an app.
 * Stop ends the reply (same as the composer's Stop). Moving the mouse on the PC, or the desktop shortcut
 * Ctrl+Alt+Shift+Backspace, stops it too — handy when Raffia's window is behind the app being operated.
 */
export default function PcControlBar({ active, shortcut, onStop }: Props) {
  useLang();
  if (!active) return null;
  return (
    <div className="approval-bar pc-bar" role="status" aria-live="polite">
      <div className="approval-row">
        <span className="pc-bar-dot" aria-hidden="true" />
        <IconMonitor size={15} className="approval-icon" />
        <span className="approval-text">
          <strong>{t("Agent mengendalikan PC")}</strong>
          <span className="pc-bar-hint">
            {" · "}
            {shortcut ? t("gerakkan mouse atau tekan Ctrl+Alt+Shift+Backspace untuk mengambil alih") : t("gerakkan mouse di PC untuk mengambil alih")}
          </span>
        </span>
        <button type="button" className="btn-danger-sm pc-bar-stop" onClick={onStop}>
          {t("Stop")}
        </button>
      </div>
    </div>
  );
}
