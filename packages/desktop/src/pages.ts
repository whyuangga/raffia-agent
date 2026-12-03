/** Tiny inline pages shown while the server boots or after it failed. */
import { getLang, L } from "./i18n.js";

const BRONZE = "#AA4D15";

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] ?? c);
}

function page(dark: boolean, body: string): string {
  const bg = dark ? "#0C0E13" : "#FAF9F6";
  const fg = dark ? "#E8E6E1" : "#1D1B18";
  const muted = dark ? "#8D8A84" : "#6B6862";
  const card = dark ? "#151820" : "#FFFFFF";
  const html = `<!doctype html><html lang="${getLang()}"><head><meta charset="utf-8"><title>Raffia</title><style>
  html,body{height:100%;margin:0}
  body{display:flex;align-items:center;justify-content:center;background:${bg};color:${fg};
    font:14px/1.5 "Segoe UI",system-ui,-apple-system,sans-serif;-webkit-user-select:none;user-select:none}
  .wrap{max-width:640px;width:calc(100% - 48px);text-align:center}
  .mark{font-size:44px;font-weight:700;letter-spacing:.5px;color:${BRONZE}}
  .sub{color:${muted};margin-top:6px}
  .spin{width:22px;height:22px;margin:22px auto 0;border:2.5px solid ${BRONZE}33;border-top-color:${BRONZE};
    border-radius:50%;animation:s 0.9s linear infinite}
  @keyframes s{to{transform:rotate(360deg)}}
  h2{margin:18px 0 6px;font-size:18px}
  pre{text-align:left;background:${card};border:1px solid ${muted}44;border-radius:10px;padding:12px;max-height:46vh;
    overflow:auto;white-space:pre-wrap;word-break:break-word;font:12px/1.45 Consolas,ui-monospace,monospace;-webkit-user-select:text;user-select:text}
  </style></head><body><div class="wrap">${body}</div></body></html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

export function splashPage(dark: boolean, note = L("Menyalakan Raffia…", "Starting Raffia…")): string {
  return page(dark, `<div class="mark">Raffia</div><div class="sub">${esc(note)}</div><div class="spin"></div>`);
}

export function errorPage(dark: boolean, message: string, tail: string): string {
  return page(
    dark,
    `<div class="mark">Raffia</div><h2>${esc(message)}</h2>
     <div class="sub">${L(
       "Pilih <b>Mulai ulang server</b> dari ikon Raffia di system tray (atau menu Raffia), atau buka log untuk detailnya.",
       "Choose <b>Restart server</b> from the Raffia icon in the system tray (or the Raffia menu), or open the log for details."
     )}</div>
     ${tail.trim() ? `<pre>${esc(tail)}</pre>` : ""}`
  );
}
