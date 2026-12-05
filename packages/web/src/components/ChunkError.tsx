/** Shown when a part of the UI that loads on demand could not be fetched (server stopped, connection lost). */
import { t } from "../i18n";

export default function ChunkError({ onClose, overlay }: { onClose?: () => void; overlay?: boolean }) {
  const box = (
    <div className="chunk-error" role="alert">
      <p>{t("Bagian ini gagal dimuat. Pastikan server Raffia masih jalan, lalu muat ulang.")}</p>
      <div className="chunk-error-actions">
        <button type="button" className="btn-primary" onClick={() => window.location.reload()}>
          {t("Muat ulang")}
        </button>
        {onClose && (
          <button type="button" className="btn-secondary" onClick={onClose}>
            {t("Tutup")}
          </button>
        )}
      </div>
    </div>
  );
  return overlay ? <div className="chunk-error-overlay">{box}</div> : box;
}
