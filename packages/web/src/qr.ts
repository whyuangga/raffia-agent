/**
 * QR code drawing for Settings → Phone access. Its own module so the QR library is only loaded with Settings
 * (phone.ts is part of the first screen).
 */
import qrcode from "qrcode-generator";

/** QR code as an SVG path (1 unit per module, quiet zone included). */
export function qrPath(text: string, margin = 4): { size: number; d: string } {
  const qr = qrcode(0, "M");
  qr.addData(text, "Byte");
  qr.make();
  const n = qr.getModuleCount();
  const parts: string[] = [];
  for (let r = 0; r < n; r++) {
    let c = 0;
    while (c < n) {
      if (!qr.isDark(r, c)) {
        c++;
        continue;
      }
      const start = c;
      while (c < n && qr.isDark(r, c)) c++;
      parts.push(`M${start + margin} ${r + margin}h${c - start}v1h-${c - start}z`);
    }
  }
  return { size: n + margin * 2, d: parts.join("") };
}
