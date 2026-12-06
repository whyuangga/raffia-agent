/**
 * Camera QR scanner for the phone app: reads the QR code from the PC's Settings → Phone access and returns
 * the server address + Access Token. Uses the built-in BarcodeDetector when the WebView has it, otherwise
 * jsQR (loaded only when needed). Pasting the copied link works too, for when the camera is unavailable.
 */
import { useEffect, useRef, useState } from "react";
import { t } from "../i18n";
import { useBackLayer } from "../back";
import { parseConnectLink } from "../phone";
import { IconX } from "./icons";

interface Detector {
  detect(source: CanvasImageSource): Promise<{ rawValue: string }[]>;
}
type DetectorCtor = {
  new (opts: { formats: string[] }): Detector;
  getSupportedFormats?: () => Promise<string[]>;
};
type JsQr = (data: Uint8ClampedArray, width: number, height: number, opts?: { inversionAttempts?: string }) => { data: string } | null;

async function makeReader(): Promise<(video: HTMLVideoElement, canvas: HTMLCanvasElement) => Promise<string | null>> {
  const Ctor = (window as unknown as { BarcodeDetector?: DetectorCtor }).BarcodeDetector;
  if (Ctor) {
    try {
      const formats = Ctor.getSupportedFormats ? await Ctor.getSupportedFormats() : ["qr_code"];
      if (formats.includes("qr_code")) {
        const det = new Ctor({ formats: ["qr_code"] });
        return async (video) => (await det.detect(video))[0]?.rawValue ?? null;
      }
    } catch {
      /* fall back to jsQR */
    }
  }
  const mod = (await import("jsqr")) as unknown as { default: JsQr };
  const jsQR = mod.default;
  return async (video, canvas) => {
    const w = video.videoWidth;
    const h = video.videoHeight;
    if (!w || !h) return null;
    const scale = Math.min(1, 720 / Math.max(w, h));
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
    const ctx = canvas.getContext("2d", { willReadFrequently: true });
    if (!ctx) return null;
    ctx.drawImage(video, 0, 0, canvas.width, canvas.height);
    const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
    return jsQR(img.data, img.width, img.height, { inversionAttempts: "dontInvert" })?.data ?? null;
  };
}

export default function QrScanner({ onResult, onClose }: { onResult: (r: { url: string; token: string }) => void; onClose: () => void }) {
  useBackLayer(true, onClose);
  const videoRef = useRef<HTMLVideoElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [hint, setHint] = useState<string | null>(null);
  const [paste, setPaste] = useState("");
  const doneRef = useRef(false);
  const resultRef = useRef(onResult);
  resultRef.current = onResult;

  useEffect(() => {
    let stream: MediaStream | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let alive = true;
    (async () => {
      if (!navigator.mediaDevices?.getUserMedia) {
        setError(t("Kamera tidak tersedia di sini. Tempel tautan dari PC di bawah."));
        return;
      }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: { ideal: "environment" } }, audio: false });
      } catch (e) {
        const name = (e as DOMException)?.name;
        setError(
          name === "NotAllowedError" || name === "SecurityError"
            ? t("Izin kamera ditolak. Izinkan kamera untuk Raffia di pengaturan HP, atau tempel tautan dari PC di bawah.")
            : t("Kamera tidak tersedia di sini. Tempel tautan dari PC di bawah.")
        );
        return;
      }
      if (!alive) {
        stream.getTracks().forEach((tr) => tr.stop());
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play().catch(() => undefined);
      const read = await makeReader().catch(() => null);
      if (!read) {
        setError(t("Pemindai QR tidak bisa dimuat. Tempel tautan dari PC di bawah."));
        return;
      }
      const tick = async () => {
        if (!alive || doneRef.current) return;
        try {
          const text = await read(video, canvasRef.current!);
          if (text) {
            const parsed = parseConnectLink(text, { strict: true });
            if (parsed) {
              doneRef.current = true;
              resultRef.current(parsed);
              return;
            }
            setHint(t("Ini bukan QR Raffia. Buka Settings → Akses dari HP di PC."));
          }
        } catch {
          /* next frame */
        }
        timer = setTimeout(() => void tick(), 220);
      };
      void tick();
    })();
    return () => {
      alive = false;
      if (timer) clearTimeout(timer);
      stream?.getTracks().forEach((tr) => tr.stop());
    };
  }, []);

  const applyPaste = () => {
    const parsed = parseConnectLink(paste);
    if (!parsed) {
      setHint(t("Tautan tidak valid. Contoh: http://100.101.2.3:8787/#raffia-token=…"));
      return;
    }
    doneRef.current = true;
    onResult(parsed);
  };

  return (
    <div className="modal-backdrop qr-scan-backdrop" onMouseDown={onClose}>
      <div className="modal qr-scan" role="dialog" aria-modal="true" aria-label={t("Pindai QR")} onMouseDown={(e) => e.stopPropagation()}>
        <div className="qr-scan-head">
          <div className="pane-card-title">{t("Pindai QR")}</div>
          <button type="button" className="ghost-icon" onClick={onClose} aria-label={t("Tutup")}>
            <IconX size={17} />
          </button>
        </div>
        <p className="pane-card-sub">{t("Di PC: buka Raffia → Settings → Akses dari HP → Tampilkan QR code, lalu arahkan kamera ke QR-nya.")}</p>
        {error ? (
          <div className="pane-notice err">{error}</div>
        ) : (
          <div className="qr-scan-view">
            <video ref={videoRef} playsInline muted />
            <span className="qr-scan-frame" aria-hidden="true" />
          </div>
        )}
        <canvas ref={canvasRef} hidden />
        {hint && <div className="pane-notice">{hint}</div>}
        <div className="field-with-btn qr-scan-paste">
          <input
            className="field"
            type="url"
            value={paste}
            placeholder={t("…atau tempel tautan dari PC")}
            onChange={(e) => setPaste(e.target.value)}
            onKeyDown={(e) => e.key === "Enter" && applyPaste()}
          />
          <button type="button" className="btn-secondary" onClick={applyPaste} disabled={!paste.trim()}>
            {t("Pakai")}
          </button>
        </div>
      </div>
    </div>
  );
}
