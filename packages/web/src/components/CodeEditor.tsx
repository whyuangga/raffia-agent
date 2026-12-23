import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { readWorkspaceFile, writeWorkspaceFile } from "../api";
import { detectCodeLang, findMatchRanges, highlightCode, highlightSearchLayer } from "../codeHighlight";
import { t } from "../i18n";
import { IconCheck, IconChevronDown, IconChevronUp, IconRefresh, IconSearch, IconShieldAlert, IconX } from "./icons";
import "./code-editor.css";

export interface CodeEditorProps {
  path: string;
  initialContent: string;
  initialHash?: string;
  aiEditing?: boolean;
  /** Bumped when the AI edits files in this session */
  reloadKey: string | number;
  conversationId?: string;
  onSaved: (content: string, hash?: string) => void;
  onClose: () => void;
}

export default function CodeEditor({
  path,
  initialContent,
  initialHash,
  aiEditing,
  reloadKey,
  conversationId,
  onSaved,
  onClose,
}: CodeEditorProps) {
  const [value, setValue] = useState(initialContent);
  const [savedContent, setSavedContent] = useState(initialContent);
  const [expectedHash, setExpectedHash] = useState<string | undefined>(initialHash);
  const [saving, setSaving] = useState(false);
  const [savedNotice, setSavedNotice] = useState(false);
  const [conflictMsg, setConflictMsg] = useState<string | null>(null);
  const [externalChanged, setExternalChanged] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);

  const [findOpen, setFindOpen] = useState(false);
  const [replaceOpen, setReplaceOpen] = useState(false);
  const [findQuery, setFindQuery] = useState("");
  const [replaceText, setReplaceText] = useState("");
  const [hitIdx, setHitIdx] = useState(0);

  const taRef = useRef<HTMLTextAreaElement>(null);
  const preRef = useRef<HTMLPreElement>(null);
  const searchLayerRef = useRef<HTMLPreElement>(null);
  const gutterRef = useRef<HTMLDivElement>(null);
  const findInputRef = useRef<HTMLInputElement>(null);
  const initialReloadRef = useRef(reloadKey);

  const dirty = value !== savedContent;
  const lang = useMemo(() => detectCodeLang(path), [path]);
  const lineCount = useMemo(() => value.split("\n").length, [value]);
  const lineNumbers = useMemo(() => Array.from({ length: lineCount }, (_, i) => i + 1).join("\n"), [lineCount]);

  // Detect if AI / workspace reloadKey changed while the editor is open
  useEffect(() => {
    if (reloadKey === initialReloadRef.current) return;
    initialReloadRef.current = reloadKey;
    let cancelled = false;
    readWorkspaceFile(path, conversationId)
      .then((fresh) => {
        if (cancelled) return;
        if (fresh.hash && fresh.hash !== expectedHash) {
          setExternalChanged(true);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [reloadKey, path, conversationId, expectedHash]);

  const matches = useMemo(() => (findOpen && findQuery ? findMatchRanges(value, findQuery) : []), [findOpen, findQuery, value]);
  const clampedHit = matches.length ? Math.min(hitIdx, matches.length - 1) : 0;

  const codeHtml = useMemo(() => highlightCode(value, lang) + "\n", [value, lang]);
  const searchHtml = useMemo(
    () => (matches.length ? highlightSearchLayer(value, matches, clampedHit) + "\n" : ""),
    [value, matches, clampedHit]
  );

  const syncScroll = () => {
    const ta = taRef.current;
    if (!ta) return;
    if (preRef.current) {
      preRef.current.scrollTop = ta.scrollTop;
      preRef.current.scrollLeft = ta.scrollLeft;
    }
    if (searchLayerRef.current) {
      searchLayerRef.current.scrollTop = ta.scrollTop;
      searchLayerRef.current.scrollLeft = ta.scrollLeft;
    }
    if (gutterRef.current) {
      gutterRef.current.scrollTop = ta.scrollTop;
    }
  };

  const save = useCallback(
    async (force = false) => {
      if (saving) return;
      setSaving(true);
      setConflictMsg(null);
      try {
        const res = await writeWorkspaceFile({
          path,
          content: value,
          expectedHash,
          force,
          conversationId,
        });
        if (!res.ok) {
          setConflictMsg(res.error ?? t("Gagal menyimpan file."));
          if (res.code === "changed") setExternalChanged(true);
          return;
        }
        setSavedContent(value);
        setExpectedHash(res.hash);
        setExternalChanged(false);
        setConflictMsg(null);
        setSavedNotice(true);
        setTimeout(() => setSavedNotice(false), 1800);
        onSaved(value, res.hash);
      } finally {
        setSaving(false);
      }
    },
    [saving, path, value, expectedHash, conversationId, onSaved]
  );

  const reloadFromDisk = async () => {
    try {
      const fresh = await readWorkspaceFile(path, conversationId);
      setValue(fresh.content);
      setSavedContent(fresh.content);
      setExpectedHash(fresh.hash);
      setExternalChanged(false);
      setConflictMsg(null);
      setConfirmDiscard(false);
      onSaved(fresh.content, fresh.hash);
    } catch (e) {
      setConflictMsg((e as Error)?.message ?? t("gagal dibuka"));
    }
  };

  const selectMatch = (index: number) => {
    if (!matches.length) return;
    const next = ((index % matches.length) + matches.length) % matches.length;
    setHitIdx(next);
    const hit = matches[next]!;
    const ta = taRef.current;
    if (ta) {
      ta.setSelectionRange(hit.start, hit.end);
    }
  };

  const replaceOne = () => {
    if (!matches.length) return;
    const hit = matches[clampedHit]!;
    const nextVal = value.slice(0, hit.start) + replaceText + value.slice(hit.end);
    setValue(nextVal);
  };

  const replaceAll = () => {
    if (!matches.length || !findQuery) return;
    let out = "";
    let last = 0;
    for (const m of matches) {
      out += value.slice(last, m.start) + replaceText;
      last = m.end;
    }
    out += value.slice(last);
    setValue(out);
    setHitIdx(0);
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const mod = e.ctrlKey || e.metaKey;
      if (!mod || e.altKey || e.shiftKey) return;
      const key = e.key.toLowerCase();
      if (key === "s") {
        e.preventDefault();
        e.stopPropagation();
        void save(false);
      } else if (key === "f") {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(true);
        setTimeout(() => findInputRef.current?.focus(), 0);
      } else if (key === "h") {
        e.preventDefault();
        e.stopPropagation();
        setFindOpen(true);
        setReplaceOpen(true);
        setTimeout(() => findInputRef.current?.focus(), 0);
      }
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => window.removeEventListener("keydown", onKeyDown, true);
  }, [save]);

  const onEditorKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    const ta = e.currentTarget;
    if (e.key === "Tab") {
      e.preventDefault();
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      if (e.shiftKey) {
        const lineStart = value.lastIndexOf("\n", start - 1) + 1;
        if (value.slice(lineStart, lineStart + 2) === "  ") {
          const next = value.slice(0, lineStart) + value.slice(lineStart + 2);
          setValue(next);
          requestAnimationFrame(() => ta.setSelectionRange(Math.max(lineStart, start - 2), Math.max(lineStart, end - 2)));
        }
      } else {
        const next = value.slice(0, start) + "  " + value.slice(end);
        setValue(next);
        requestAnimationFrame(() => ta.setSelectionRange(start + 2, start + 2));
      }
    } else if (e.key === "Enter") {
      const start = ta.selectionStart;
      const end = ta.selectionEnd;
      const lineStart = value.lastIndexOf("\n", start - 1) + 1;
      const indent = /^[ \t]*/.exec(value.slice(lineStart, start))?.[0] ?? "";
      if (indent) {
        e.preventDefault();
        const insert = "\n" + indent;
        const next = value.slice(0, start) + insert + value.slice(end);
        setValue(next);
        requestAnimationFrame(() => ta.setSelectionRange(start + insert.length, start + insert.length));
      }
    }
  };

  const requestClose = () => {
    if (dirty && !confirmDiscard) {
      setConfirmDiscard(true);
      return;
    }
    onClose();
  };

  return (
    <div className="ce-root">
      <div className="ce-bar">
        <span className="ce-status">
          {dirty ? (
            <>
              <span className="ce-dirty-dot" aria-hidden="true" />
              <span>{t("Belum disimpan")}</span>
            </>
          ) : savedNotice ? (
            <>
              <IconCheck size={13} />
              <span>{t("Tersimpan")}</span>
            </>
          ) : (
            <span>{t("{n} baris", { n: lineCount })}</span>
          )}
        </span>
        <button
          type="button"
          className="ce-btn"
          onClick={() => {
            setFindOpen((v) => !v);
            if (!findOpen) setTimeout(() => findInputRef.current?.focus(), 0);
          }}
          title={t("Cari & ganti (Ctrl+F / Ctrl+H)")}
        >
          <IconSearch size={13} />
          <span>{t("Cari")}</span>
        </button>
        <button type="button" className="ce-btn" onClick={requestClose}>
          <span>{t("Selesai edit")}</span>
        </button>
        <button
          type="button"
          className="ce-btn primary"
          onClick={() => void save(false)}
          disabled={saving || !dirty}
          title={t("Simpan file (Ctrl+S)")}
        >
          <IconCheck size={13} />
          <span>{saving ? t("Menyimpan…") : t("Simpan")}</span>
        </button>
      </div>

      {confirmDiscard && dirty && (
        <div className="ce-warn" role="alert">
          <IconShieldAlert size={14} />
          <span>{t("Ada perubahan yang belum disimpan. Buang perubahan?")}</span>
          <span className="ce-warn-actions">
            <button type="button" className="ce-btn" onClick={() => setConfirmDiscard(false)}>
              {t("Lanjut edit")}
            </button>
            <button type="button" className="ce-btn" onClick={onClose}>
              {t("Buang perubahan")}
            </button>
          </span>
        </div>
      )}

      {(aiEditing || externalChanged || conflictMsg) && (
        <div className="ce-warn" role="alert">
          <IconShieldAlert size={14} />
          <span>
            {conflictMsg ??
              (externalChanged
                ? t("File ini baru saja berubah di disk (misalnya oleh AI). Muat ulang dulu supaya tidak saling menimpa.")
                : t("AI sedang bekerja di folder ini — hati-hati kalau mengedit file yang sama."))}
          </span>
          <span className="ce-warn-actions">
            <button type="button" className="ce-btn" onClick={() => void reloadFromDisk()}>
              <IconRefresh size={12} />
              <span>{t("Muat ulang")}</span>
            </button>
            {conflictMsg && (
              <button type="button" className="ce-btn primary" onClick={() => void save(true)} disabled={saving}>
                <span>{t("Simpan tetap")}</span>
              </button>
            )}
          </span>
        </div>
      )}

      {findOpen && (
        <div className="ce-find">
          <div className="ce-find-row">
            <input
              ref={findInputRef}
              className="ce-find-input"
              value={findQuery}
              placeholder={t("Cari teks…")}
              aria-label={t("Cari teks…")}
              onChange={(e) => {
                setFindQuery(e.target.value);
                setHitIdx(0);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  selectMatch(e.shiftKey ? clampedHit - 1 : clampedHit + 1);
                } else if (e.key === "Escape") {
                  setFindOpen(false);
                }
              }}
            />
            <span className="ce-find-count">
              {findQuery ? `${matches.length ? clampedHit + 1 : 0}/${matches.length}` : "0/0"}
            </span>
            <button type="button" className="ce-btn" onClick={() => selectMatch(clampedHit - 1)} disabled={!matches.length} aria-label={t("Sebelumnya")}>
              <IconChevronUp size={13} />
            </button>
            <button type="button" className="ce-btn" onClick={() => selectMatch(clampedHit + 1)} disabled={!matches.length} aria-label={t("Berikutnya")}>
              <IconChevronDown size={13} />
            </button>
            <button type="button" className="ce-btn" onClick={() => setReplaceOpen((v) => !v)}>
              {t("Ganti")}
            </button>
            <button type="button" className="ce-btn" onClick={() => setFindOpen(false)} aria-label={t("Tutup")}>
              <IconX size={13} />
            </button>
          </div>
          {replaceOpen && (
            <div className="ce-find-row">
              <input
                className="ce-find-input"
                value={replaceText}
                placeholder={t("Ganti dengan…")}
                aria-label={t("Ganti dengan…")}
                onChange={(e) => setReplaceText(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "Enter") {
                    e.preventDefault();
                    replaceOne();
                  }
                }}
              />
              <button type="button" className="ce-btn" onClick={replaceOne} disabled={!matches.length}>
                {t("Ganti satu")}
              </button>
              <button type="button" className="ce-btn" onClick={replaceAll} disabled={!matches.length}>
                {t("Ganti semua")}
              </button>
            </div>
          )}
        </div>
      )}

      <div className="ce-stage">
        <div className="ce-gutter" ref={gutterRef} aria-hidden="true">
          {lineNumbers}
        </div>
        <div className="ce-editor-wrap">
          {searchHtml && (
            <pre
              ref={searchLayerRef}
              className="ce-layer ce-search-layer"
              aria-hidden="true"
              dangerouslySetInnerHTML={{ __html: searchHtml }}
            />
          )}
          <pre
            ref={preRef}
            className="ce-layer"
            aria-hidden="true"
            dangerouslySetInnerHTML={{ __html: codeHtml }}
          />
          <textarea
            ref={taRef}
            className="ce-textarea"
            value={value}
            spellCheck={false}
            autoCapitalize="off"
            autoComplete="off"
            autoCorrect="off"
            aria-label={t("Editor kode {path}", { path })}
            onChange={(e) => setValue(e.target.value)}
            onScroll={syncScroll}
            onKeyDown={onEditorKeyDown}
          />
        </div>
      </div>
    </div>
  );
}
