import type { ToolImage } from "@raffia/shared";

/**
 * #21 Extract representative JPEG frames from a short video / screen recording right in HTML5 <video>+<canvas>,
 * plus resize attached images so vision models can read them without external ffmpeg setup.
 */

const VIDEO_EXT_RE = /\.(mp4|webm|mov|m4v|ogv|mkv)$/i;
const IMAGE_EXT_RE = /\.(png|jpe?g|webp|gif)$/i;

export function isVideoFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.startsWith("video/") || VIDEO_EXT_RE.test(file.name);
}

export function isImageFile(file: Pick<File, "name" | "type">): boolean {
  return file.type.startsWith("image/") || IMAGE_EXT_RE.test(file.name);
}

function formatStamp(sec: number): string {
  const total = Math.max(0, Math.floor(sec));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, "0")}`;
}

function canvasToBase64Jpeg(canvas: HTMLCanvasElement, quality = 0.78): string {
  const dataUrl = canvas.toDataURL("image/jpeg", quality);
  const comma = dataUrl.indexOf(",");
  return comma >= 0 ? dataUrl.slice(comma + 1) : dataUrl;
}

export async function extractVideoFrames(
  file: File,
  opts: { maxFrames?: number; maxSide?: number } = {}
): Promise<{ images: ToolImage[]; durationSec: number }> {
  const maxFrames = opts.maxFrames ?? 5;
  const maxSide = opts.maxSide ?? 1024;
  const url = URL.createObjectURL(file);
  const video = document.createElement("video");
  video.muted = true;
  video.playsInline = true;
  video.preload = "auto";

  try {
    await new Promise<void>((resolve, reject) => {
      const timer = window.setTimeout(() => reject(new Error("Video timeout")), 15_000);
      video.onloadedmetadata = () => {
        window.clearTimeout(timer);
        resolve();
      };
      video.onerror = () => {
        window.clearTimeout(timer);
        reject(new Error("Unreadable video"));
      };
      video.src = url;
    });

    const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const count = duration < 1.2 ? 1 : Math.min(maxFrames, Math.max(2, Math.ceil(duration / 2)));
    const times: number[] = [];
    for (let i = 0; i < count; i++) {
      const frac = count === 1 ? 0.2 : 0.08 + (0.84 * i) / (count - 1);
      times.push(Math.min(Math.max(0, duration * frac), Math.max(0, duration - 0.05)));
    }

    const rawW = video.videoWidth || 640;
    const rawH = video.videoHeight || 360;
    const scale = Math.min(1, maxSide / Math.max(rawW, rawH));
    const w = Math.max(16, Math.round(rawW * scale));
    const h = Math.max(16, Math.round(rawH * scale));

    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");

    const images: ToolImage[] = [];
    for (const tSec of times) {
      await new Promise<void>((resolve) => {
        const timer = window.setTimeout(() => resolve(), 3000);
        video.onseeked = () => {
          window.clearTimeout(timer);
          resolve();
        };
        try {
          video.currentTime = tSec;
        } catch {
          window.clearTimeout(timer);
          resolve();
        }
      });
      ctx.drawImage(video, 0, 0, w, h);
      // Small timestamp badge in bottom-right corner so the model sees frame progression
      const label = `t=${formatStamp(tSec)}`;
      ctx.font = "600 13px ui-monospace, monospace";
      const padX = 6;
      const boxW = ctx.measureText(label).width + padX * 2;
      ctx.fillStyle = "rgba(0,0,0,0.68)";
      ctx.fillRect(w - boxW - 8, h - 26, boxW, 20);
      ctx.fillStyle = "#ffffff";
      ctx.fillText(label, w - boxW - 8 + padX, h - 11);

      const b64 = canvasToBase64Jpeg(canvas, 0.78);
      if (b64) images.push({ mimeType: "image/jpeg", data: b64 });
    }
    return { images, durationSec: duration };
  } finally {
    video.removeAttribute("src");
    video.load();
    URL.revokeObjectURL(url);
  }
}

export async function extractImageAttachment(file: File, maxSide = 1280): Promise<ToolImage> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error("Unreadable image"));
      el.src = url;
    });
    const rawW = img.naturalWidth || 640;
    const rawH = img.naturalHeight || 480;
    const scale = Math.min(1, maxSide / Math.max(rawW, rawH));
    const w = Math.max(1, Math.round(rawW * scale));
    const h = Math.max(1, Math.round(rawH * scale));
    const canvas = document.createElement("canvas");
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("Canvas unavailable");
    ctx.drawImage(img, 0, 0, w, h);
    return { mimeType: "image/jpeg", data: canvasToBase64Jpeg(canvas, 0.85) };
  } finally {
    URL.revokeObjectURL(url);
  }
}
