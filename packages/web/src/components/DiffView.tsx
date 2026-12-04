import { useState } from "react";
import { formatHunks, type FileDiff } from "@raffia/shared";
import { t } from "../i18n";
import { IconCheck, IconChevronRight, IconCopy, IconFile } from "./icons";

/** Total "+N −M" of several file changes. */
export function diffTotals(diffs: FileDiff[]): { added: number; removed: number } {
  return diffs.reduce((s, d) => ({ added: s.added + d.added, removed: s.removed + d.removed }), { added: 0, removed: 0 });
}

export function DiffCounts({ added, removed }: { added: number; removed: number }) {
  return (
    <span className="diff-counts">
      {added > 0 && <span className="diff-add-n">+{added}</span>}
      {removed > 0 && <span className="diff-del-n">−{removed}</span>}
    </span>
  );
}

function kindLabel(d: FileDiff): string | null {
  if (d.kind === "create") return t("baru");
  if (d.kind === "delete") return t("dihapus");
  if (d.kind === "move") return t("dipindah");
  return null;
}

/** Red/green line view of one file change (like a pull-request diff). */
function FileDiffBlock({ diff, defaultOpen }: { diff: FileDiff; defaultOpen: boolean }) {
  const [open, setOpen] = useState(defaultOpen);
  const [copied, setCopied] = useState(false);
  const label = kindLabel(diff);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(`--- ${diff.path}\n+++ ${diff.newPath ?? diff.path}\n${formatHunks(diff.hunks, 200_000)}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 1500);
    } catch {
      /* clipboard unavailable */
    }
  };
  return (
    <div className={`diff-file ${open ? "open" : ""}`}>
      <div className="diff-file-head">
        <button type="button" className="diff-file-toggle" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
          <IconChevronRight size={12} className={`step-caret ${open ? "down" : ""}`} />
          <IconFile size={13} />
          <span className="diff-path" title={diff.absPath}>
            {diff.path}
            {diff.kind === "move" && diff.newPath ? ` → ${diff.newPath}` : ""}
          </span>
          {label && <span className={`diff-kind ${diff.kind}`}>{label}</span>}
          <DiffCounts added={diff.added} removed={diff.removed} />
        </button>
        {diff.hunks.length > 0 && (
          <button type="button" className="diff-copy" onClick={copy} aria-label={t("Salin diff")} title={t("Salin diff")}>
            {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
          </button>
        )}
      </div>
      {open && diff.hunks.length > 0 && (
        <div className="diff-body" role="table">
          {diff.hunks.map((h, hi) => {
            let o = h.oldStart;
            let n = h.newStart;
            return (
              <div className="diff-hunk" key={hi}>
                {hi > 0 && <div className="diff-sep">⋯</div>}
                {h.lines.map((line, li) => {
                  const mark = line[0];
                  const text = line.slice(1);
                  const cls = mark === "+" ? "add" : mark === "-" ? "del" : "ctx";
                  const oldNo = mark === "+" ? "" : o++;
                  const newNo = mark === "-" ? "" : n++;
                  return (
                    <div className={`diff-line ${cls}`} key={li} role="row">
                      <span className="diff-no">{oldNo}</span>
                      <span className="diff-no">{newNo}</span>
                      <span className="diff-mark">{mark === " " ? "" : mark === "-" ? "−" : "+"}</span>
                      <span className="diff-text">{text || " "}</span>
                    </div>
                  );
                })}
              </div>
            );
          })}
          {diff.truncated && <div className="diff-sep">{t("Diff dipotong agar tetap ringan.")}</div>}
        </div>
      )}
      {open && diff.hunks.length === 0 && (
        <div className="diff-empty">{diff.kind === "move" ? t("Isi file tidak berubah.") : t("Tidak ada baris teks untuk ditampilkan.")}</div>
      )}
    </div>
  );
}

export function DiffView({ diffs }: { diffs: FileDiff[] }) {
  return (
    <div className="diff-view">
      {diffs.map((d, i) => (
        <FileDiffBlock key={`${d.absPath}-${i}`} diff={d} defaultOpen={diffs.length <= 3} />
      ))}
    </div>
  );
}
