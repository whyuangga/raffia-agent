/**
 * Dedicated AI self-review pass before committing (#7: `/periksa` · `/review`, plus button in ReviewPane).
 * Collects uncommitted git changes (skipping secret files), formats line-numbered diffs within a safe budget,
 * and supplies read-only reviewer instructions so the model hunts for real bugs without touching any file.
 */
import type { ReviewFile, UiLang } from "@raffia/shared";
import { pick } from "./i18n.js";
import { getReview } from "./review.js";
import { isSecretPath } from "./workspace.js";

const MAX_DIFF_CHARS = 36_000;

export type PreparedReview =
  | { status: "no_repo"; message: string }
  | { status: "clean"; message: string }
  | { status: "ready"; prompt: string; fileCount: number };

function formatReviewFile(f: ReviewFile): string {
  const target = f.newPath ? `${f.path} -> ${f.newPath}` : f.path;
  if (isSecretPath(f.path) || (f.newPath && isSecretPath(f.newPath))) {
    return `### [${f.status}] ${target}\n(secret file omitted)`;
  }
  if (f.binary) {
    return `### [${f.status}] ${target} (binary / large file)`;
  }
  const chunks: string[] = [`### [${f.status}] ${target} (+${f.added} -${f.removed})`];
  for (const h of f.hunks) {
    chunks.push(`@@ -${h.oldStart},${h.oldLines} +${h.newStart},${h.newLines} @@`);
    let newLine = h.newStart;
    let oldLine = h.oldStart;
    for (const raw of h.lines) {
      const prefix = raw[0] ?? " ";
      const body = raw.slice(1);
      if (prefix === "+") {
        chunks.push(`+${String(newLine).padStart(4, " ")} | ${body}`);
        newLine++;
      } else if (prefix === "-") {
        chunks.push(`-${String(oldLine).padStart(4, " ")} | ${body}`);
        oldLine++;
      } else {
        chunks.push(` ${String(newLine).padStart(4, " ")} | ${body}`);
        newLine++;
        oldLine++;
      }
    }
  }
  if (f.truncated) chunks.push("… (diff truncated — use read_file if you need more lines)");
  return chunks.join("\n");
}

export async function prepareCodeReview(workDir: string, lang?: UiLang): Promise<PreparedReview> {
  const state = await getReview(workDir);
  if (!state.repo) {
    return {
      status: "no_repo",
      message: state.noGit
        ? pick(lang, "Git tidak ditemukan di perangkat ini, jadi perubahan belum bisa diperiksa.", "Git was not found on this machine, so uncommitted changes cannot be reviewed.")
        : pick(lang, "Folder proyek ini bukan repositori Git, jadi belum ada perubahan yang belum di-commit untuk diperiksa.", "This project folder is not a Git repository, so there are no uncommitted changes to review."),
    };
  }
  if (state.files.length === 0) {
    return {
      status: "clean",
      message: pick(
        lang,
        "Tidak ada perubahan yang belum di-commit di folder proyek ini — semuanya sudah bersih.",
        "There are no uncommitted changes in this project folder — the working tree is clean."
      ),
    };
  }

  const sections: string[] = [];
  let used = 0;
  let omitted = 0;
  for (const f of state.files) {
    const rendered = formatReviewFile(f);
    if (used + rendered.length > MAX_DIFF_CHARS && sections.length > 0) {
      omitted++;
      continue;
    }
    const piece = rendered.slice(0, Math.max(800, MAX_DIFF_CHARS - used));
    sections.push(piece);
    used += piece.length;
  }
  if (omitted > 0 || state.truncated) {
    sections.push(
      pick(
        lang,
        `… (${omitted} file lain belum dimuat penuh di ringkasan ini — panggil read_file atau search_files bila perlu memeriksanya).`,
        `… (${omitted} additional changed file(s) omitted from this summary — call read_file or search_files if you need to inspect them).`
      )
    );
  }

  const header = pick(
    lang,
    [
      "PUTARAN PEMERIKSAAN ULANG KODE (HANYA BACA — JANGAN MENGUBAH FILE APA PUN):",
      "Periksa perubahan yang belum di-commit di bawah ini dengan kritis sebelum pengguna melakukan commit.",
      "Fokus hanya pada masalah nyata:",
      "1. Bug logika, null/undefined, race condition, atau kasus pinggiran yang terlewat.",
      "2. Regresi perilaku, tipe/kontrak API yang tidak cocok, atau kebocoran keamanan/secret.",
      "3. Tes penting yang belum mencakup perubahan baru.",
      "Aturan laporan:",
      "- Sebutkan nama file dan nomor baris (mis. `src/foo.ts:42`) beserta penjelasan singkat dan cara memperbaikinya.",
      "- Boleh memakai `read_file` atau `search_files` kalau butuh melihat konteks di sekitar perubahan, tetapi JANGAN mengubah file.",
      "- Jangan mempermasalahkan gaya penulisan sepele. Kalau tidak ada bug atau risiko berarti, nyatakan dengan singkat bahwa perubahan aman untuk di-commit.",
    ].join("\n"),
    [
      "DEDICATED CODE REVIEW PASS (READ-ONLY — DO NOT MODIFY ANY FILES):",
      "Carefully review the uncommitted changes below before the user commits them.",
      "Focus strictly on real issues:",
      "1. Logic bugs, null/undefined hazards, race conditions, or missed edge cases.",
      "2. Regressions, mismatched API/type contracts, or security/secret issues.",
      "3. Important missing test coverage for the changed behavior.",
      "Reporting rules:",
      "- Cite exact file paths and line numbers (e.g. `src/foo.ts:42`) with a concise explanation and suggested fix.",
      "- You may use `read_file` or `search_files` if you need surrounding context, but DO NOT edit any files.",
      "- Skip nitpicks. If no meaningful bugs or risks are found, state briefly that the changes look ready to commit.",
    ].join("\n")
  );

  return {
    status: "ready",
    fileCount: state.files.length,
    prompt: `${header}\n\nBranch: ${state.branch || "(detached)"}\nChanged files (${state.files.length}):\n\n${sections.join("\n\n")}`,
  };
}
