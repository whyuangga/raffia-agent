/**
 * `terminal` tool: the AI reads and types into the built-in terminal the user sees (right panel → Terminal).
 * For a server that keeps running (npm run dev), an interactive login (gh auth login, npm login) the user
 * answers in the terminal, or reading what the user ran there (build errors).
 *
 * Commands go through the same checks as the shell tool (access mode, guard, blocked patterns).
 */
import type { ToolResult } from "@raffia/shared";
import { terminalText } from "@raffia/shared";
import type { ToolSchema } from "./llm.js";
import type { ToolContext } from "./tools.js";
import { contextMode } from "./access.js";
import { gateCommand } from "./shell.js";
import { pick } from "./i18n.js";
import { getTerminals, MAX_TERMINALS } from "./terminals.js";

export const TERMINAL_TOOL = "terminal";

/** The lines a text types into a shell (split at Enter / new line), without escape sequences and control keys. */
export function typedLines(text: string): string[] {
  return text
    .split(/[\r\n]+/)
    .map((line) => line.replace(/\x1b\[[0-9;?]*[A-Za-z~]|\x1bO[A-Za-z]|[\x00-\x1f\x7f]/g, "").trim())
    .filter(Boolean);
}

export const terminalToolSchemas: ToolSchema[] = [
  {
    type: "function",
    function: {
      name: TERMINAL_TOOL,
      description:
        "Terminal bawaan Raffia yang juga dilihat dan bisa diketik pengguna (panel kanan → Terminal). " +
        "Pakai untuk: perintah yang terus berjalan (server dev, watcher), login interaktif yang dijawab pengguna (gh auth login, npm login, vercel login), " +
        "atau membaca keluaran yang pengguna jalankan sendiri (error build). Untuk perintah biasa yang selesai sendiri, tetap pakai tool shell. " +
        "action: list = daftar terminal; read = baca keluaran terakhir; run = ketik perintah + Enter (terminal baru dibuat bila belum ada atau new: true), lalu kembalikan keluarannya setelah menunggu; " +
        "write = kirim teks/tombol ke program yang menunggu jawaban (\\r = Enter, \\u0003 = Ctrl+C, \\u001b[B = panah bawah, \\u001b[A = panah atas). " +
        "Kata sandi, kode OTP, dan kode verifikasi selalu diketik pengguna sendiri di terminal — minta pengguna melakukannya, jangan menebak. " +
        "Mengikuti mode akses seperti tool shell.",
      parameters: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["list", "read", "run", "write"], description: "Yang dilakukan" },
          id: { type: "string", description: "Id terminal (dari list). Kosong = terminal yang terakhir dipakai / yang terbaru" },
          command: { type: "string", description: "run: perintah yang diketik" },
          text: { type: "string", description: "write: teks/tombol yang dikirim apa adanya" },
          new: { type: "boolean", description: "run: buka terminal baru (mis. server sudah berjalan di terminal lain)" },
          wait_ms: { type: "integer", minimum: 0, maximum: 30000, description: "run/write: tunggu keluaran sampai ms ini (default 3000; berhenti lebih awal bila keluaran diam)" },
          lines: { type: "integer", minimum: 1, maximum: 400, description: "read: jumlah baris terakhir (default 80)" },
        },
        required: ["action"],
      },
    },
  },
];

const MAX_TEXT = 12_000;

function pickTerminal(id: unknown): string | null {
  const m = getTerminals();
  if (!m) return null;
  if (typeof id === "string" && id && m.has(id)) return id;
  if (m.lastUsed && m.has(m.lastUsed)) return m.lastUsed;
  const all = m.list();
  return all.length ? all[all.length - 1].id : null;
}

/** Waits until the terminal prints nothing for a moment (or the time is up) */
async function settle(id: string, waitMs: number, signal?: AbortSignal): Promise<void> {
  const m = getTerminals();
  if (!m || waitMs <= 0) return;
  const start = Date.now();
  let last = m.written(id);
  let quietSince = Date.now();
  while (Date.now() - start < waitMs && !signal?.aborted) {
    await new Promise((r) => setTimeout(r, 150));
    const now = m.written(id);
    if (now !== last) {
      last = now;
      quietSince = Date.now();
    } else if (Date.now() - quietSince > 900 && Date.now() - start > 500) break;
  }
}

function clip(text: string): string {
  return text.length > MAX_TEXT ? `…\n${text.slice(-MAX_TEXT)}` : text;
}

/** Text after the mark, or the last lines when the mark fell out of the buffer */
function outputSince(id: string, key: string): string {
  const m = getTerminals();
  if (!m) return "";
  const raw = m.since(id, key);
  m.unmark(id, key);
  return clip(raw === null ? m.read(id, 120) : terminalText(raw));
}

export async function terminalTool(args: Record<string, unknown>, ctx: ToolContext): Promise<ToolResult> {
  const L = (id: string, en: string) => pick(ctx.lang, id, en);
  const m = getTerminals();
  if (!m) return { output: L("Terminal bawaan tidak tersedia di sini.", "The built-in terminal is not available here.") };
  const action = String(args.action ?? "");
  const waitMs = Math.max(0, Math.min(30_000, Number(args.wait_ms ?? 3000) || 0));

  if (action === "list") {
    const all = m.list();
    if (!all.length) return { output: L("Belum ada terminal. Pakai action run untuk membuka satu.", "No terminals yet. Use action run to open one.") };
    return {
      output: all
        .map((t) => `${t.id} · ${t.title} · ${t.shell || "shell"} · ${t.cwd} · ${t.running ? L("berjalan", "running") : L("berhenti", "stopped")}${t.pty ? "" : L(" · mode sederhana", " · simple mode")}`)
        .join("\n"),
    };
  }

  if (action === "read") {
    const id = pickTerminal(args.id);
    if (!id) return { output: L("Belum ada terminal.", "No terminals yet.") };
    const lines = Math.max(1, Math.min(400, Number(args.lines ?? 80) || 80));
    const text = m.read(id, lines);
    const info = m.get(id);
    return { output: `[${id} · ${info?.title ?? ""}${info?.running ? "" : L(" · berhenti", " · stopped")}]\n${clip(text) || L("(kosong)", "(empty)")}` };
  }

  if (action === "run") {
    const command = String(args.command ?? "").replace(/[\r\n]+$/, "");
    if (!command.trim()) return { output: L("command kosong.", "Empty command.") };
    let id = args.new === true ? null : pickTerminal(args.id);
    const cwd = id ? m.get(id)?.cwd : ctx.workspaceDir;
    // Several lines are several commands: each one is checked on its own
    for (const line of typedLines(command)) {
      const gate = await gateCommand(line, ctx, { cwd });
      if (!gate.ok) return { output: gate.output };
    }
    if (!id) {
      if (m.list().length >= MAX_TERMINALS) return { output: L(`Sudah ada ${MAX_TERMINALS} terminal. Tutup salah satu dulu atau pakai id yang ada.`, `There are already ${MAX_TERMINALS} terminals. Close one first or use an existing id.`) };
      id = m.create({ cwd: ctx.workspaceDir }).id;
      // Let the shell print its prompt first
      await settle(id, 1500, ctx.signal);
    }
    m.lastUsed = id;
    const key = `run-${Date.now()}`;
    m.mark(id, key);
    m.write(id, `${command}\r`);
    await settle(id, waitMs, ctx.signal);
    const info = m.get(id);
    return {
      output:
        `[${id} · ${info?.title ?? ""}${info?.running ? "" : L(" · berhenti", " · stopped")}]\n${outputSince(id, key) || L("(belum ada keluaran)", "(no output yet)")}\n\n` +
        L("(Terminal tetap terbuka di panel kanan. Baca lagi nanti dengan action read.)", "(The terminal stays open in the right panel. Read it again later with action read.)"),
    };
  }

  if (action === "write") {
    const text = String(args.text ?? "");
    if (!text) return { output: L("text kosong.", "Empty text.") };
    const id = pickTerminal(args.id);
    if (!id) return { output: L("Belum ada terminal. Pakai action run dulu.", "No terminals yet. Use action run first.") };
    // Plain keys (Enter, arrows, Ctrl+C) answer a prompt; typed text is checked like a command. In Read-only
    // mode every write asks first (an answer to a prompt can change things too).
    // Each Enter runs a line on its own, so each line is checked (joined they could hide a risky command)
    const typed = typedLines(text);
    if (typed.length) {
      for (const line of typed) {
        const gate = await gateCommand(line, ctx, { cwd: m.get(id)?.cwd });
        if (!gate.ok) return { output: gate.output };
      }
    } else if (contextMode(ctx) === "read-only" && text !== "\x03") {
      const ok = ctx.confirm ? await ctx.confirm("shell", "run", { command: JSON.stringify(text) }, L("Kirim tombol ke terminal?", "Send keys to the terminal?")) : false;
      if (!ok) return { output: L("Ditolak (mode Read-only).", "Refused (Read-only mode).") };
    }
    m.lastUsed = id;
    const key = `write-${Date.now()}`;
    m.mark(id, key);
    m.write(id, text);
    await settle(id, waitMs, ctx.signal);
    return { output: outputSince(id, key) || L("(terkirim; belum ada keluaran baru)", "(sent; no new output yet)") };
  }

  return { output: L(`action tidak dikenal: ${action}`, `Unknown action: ${action}`) };
}

/** One line for the system prompt while the user has terminals open (so "the error in my terminal" is found) */
export function terminalsPrompt(): string {
  const all = getTerminals()?.list() ?? [];
  if (!all.length) return "";
  const list = all
    .slice(0, MAX_TERMINALS)
    .map((t) => `${t.id} "${t.title}"${t.running ? "" : " (stopped)"}`)
    .join(", ");
  return `Built-in terminals the user has open (right panel → Terminal): ${list}. When the user mentions an error, a server, or output "in the terminal", read it with the terminal tool (action read).`;
}
