import { useEffect, useRef, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { WorkspaceFileContent } from "@raffia/shared";
import { forgetPreviewBase, isNativeApp, readWorkspaceFile, readWorkspaceRaw, workspacePreviewUrl } from "../api";
import { desktopBridge } from "../desktop";
import { baseName, canOpenExternally, fileKind } from "../files";
import { IconAtSign, IconChevronLeft, IconCode, IconDownload, IconExternal, IconEye, IconFile, IconFolderOpen, IconRefresh } from "./icons";
import { t } from "../i18n";

interface Props {
  path: string;
  /** Changes when the file may have changed (a turn ended, an edit tool ran): the view reloads */
  reloadKey: string | number;
  onBack: () => void;
  /** Puts this file's @mention in the chat box */
  onMention?: (path: string) => void;
}

/**
 * One workspace file in the right panel: a web page runs live (sandboxed iframe), Markdown is rendered, pictures and
 * media play, text is shown as is. Office files and PDFs open in their own program (desktop) or download.
 */
export default function FileViewer({ path, reloadKey, onBack, onMention }: Props) {
  const kind = fileKind(path);
  const desktop = desktopBridge()?.files;
  // Rendered page / Markdown, or its source
  const [source, setSource] = useState(false);
  const [text, setText] = useState<WorkspaceFileContent | null>(null);
  const [objectUrl, setObjectUrl] = useState<string | null>(null);
  const [pageUrl, setPageUrl] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [manual, setManual] = useState(0);
  const [note, setNote] = useState<string | null>(null);
  const urlRef = useRef<string | null>(null);

  // Another file: nothing of the previous one may show while the new one loads
  useEffect(() => {
    setSource(false);
    setText(null);
    setObjectUrl(null);
    setPageUrl(null);
  }, [path]);

  const showsText = kind === "text" || ((kind === "markdown" || kind === "html") && source);
  const showsBlob = kind === "image" || kind === "media";
  const showsPage = kind === "html" && !source;

  useEffect(() => {
    let cancelled = false;
    setError(null);
    const fail = (e: unknown) => !cancelled && setError((e as Error)?.message ?? t("gagal dibuka"));
    if (showsText || kind === "markdown") {
      readWorkspaceFile(path).then((c) => !cancelled && setText(c), fail);
    }
    if (showsBlob) {
      readWorkspaceRaw(path).then((blob) => {
        if (cancelled) return;
        const url = URL.createObjectURL(blob);
        if (urlRef.current) URL.revokeObjectURL(urlRef.current);
        urlRef.current = url;
        setObjectUrl(url);
      }, fail);
    }
    if (showsPage) {
      workspacePreviewUrl(path).then((url) => {
        if (cancelled) return;
        // A new value reloads the iframe (the page is served fresh each time)
        setPageUrl(`${url}${url.includes("?") ? "&" : "?"}r=${Date.now()}`);
      }, fail);
    }
    return () => {
      cancelled = true;
    };
  }, [path, kind, showsText, showsBlob, showsPage, reloadKey, manual]);

  useEffect(
    () => () => {
      if (urlRef.current) URL.revokeObjectURL(urlRef.current);
    },
    []
  );

  const flash = (msg: string) => {
    setNote(msg);
    setTimeout(() => setNote(null), 2600);
  };

  const openInApp = async () => {
    if (!desktop || !(await desktop.open(path))) flash(t("Tidak bisa membuka file ini di aplikasi lain."));
  };
  const showInFolder = async () => {
    if (desktop) await desktop.show(path);
  };
  const download = async () => {
    try {
      const blob = await readWorkspaceRaw(path);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = baseName(path);
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch (e) {
      flash((e as Error)?.message ?? t("gagal dibuka"));
    }
  };
  const openTab = async () => {
    try {
      window.open(await workspacePreviewUrl(path), "_blank", "noopener");
    } catch (e) {
      flash((e as Error)?.message ?? t("gagal dibuka"));
    }
  };
  const reload = () => {
    if (error && kind === "html") forgetPreviewBase();
    setManual((n) => n + 1);
  };

  const canToggle = kind === "html" || kind === "markdown";
  const canDownload = !desktop && !isNativeApp() && kind !== "html";

  return (
    <div className="rp-body fv">
      <div className="rp-preview-head fv-head">
        <button type="button" className="ghost-icon" onClick={onBack} aria-label={t("Kembali")} title={t("Kembali")}>
          <IconChevronLeft size={16} />
        </button>
        <span className="mono-sm rp-preview-path" title={path}>
          {path}
        </span>
        <span className="fv-actions">
          {onMention && (
            <button
              type="button"
              className="ghost-icon"
              onClick={() => onMention(path)}
              title={t("Sebut di chat")}
              aria-label={t("Sebut di chat")}
            >
              <IconAtSign size={15} />
            </button>
          )}
          {canToggle && (
            <button
              type="button"
              className="ghost-icon"
              onClick={() => setSource((v) => !v)}
              title={source ? t("Lihat tampilan") : t("Lihat kode")}
              aria-label={source ? t("Lihat tampilan") : t("Lihat kode")}
            >
              {source ? <IconEye size={15} /> : <IconCode size={15} />}
            </button>
          )}
          <button type="button" className="ghost-icon" onClick={reload} title={t("Muat ulang")} aria-label={t("Muat ulang")}>
            <IconRefresh size={15} />
          </button>
          {desktop && canOpenExternally(path) ? (
            // Desktop: the file's own program (a web page opens in the normal browser)
            <button type="button" className="ghost-icon" onClick={openInApp} title={t("Buka di aplikasi")} aria-label={t("Buka di aplikasi")}>
              <IconExternal size={15} />
            </button>
          ) : (
            kind === "html" && (
              <button type="button" className="ghost-icon" onClick={openTab} title={t("Buka di tab baru")} aria-label={t("Buka di tab baru")}>
                <IconExternal size={15} />
              </button>
            )
          )}
          {desktop && (
            <button type="button" className="ghost-icon" onClick={showInFolder} title={t("Tampilkan di folder")} aria-label={t("Tampilkan di folder")}>
              <IconFolderOpen size={15} />
            </button>
          )}
          {canDownload && (
            <button type="button" className="ghost-icon" onClick={download} title={t("Unduh")} aria-label={t("Unduh")}>
              <IconDownload size={15} />
            </button>
          )}
        </span>
      </div>

      {note && <div className="fv-note" role="status">{note}</div>}

      {error ? (
        <div className="rp-note">
          {path}: {error}
        </div>
      ) : showsPage ? (
        pageUrl && (
          <iframe
            key={pageUrl}
            className="fv-frame"
            src={pageUrl}
            title={baseName(path)}
            // Opaque origin: the page cannot reach the Raffia API, the app's storage or the token
            sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
            referrerPolicy="no-referrer"
          />
        )
      ) : kind === "markdown" && !source ? (
        text && (
          <div className="fv-md md">
            <ReactMarkdown
              remarkPlugins={[remarkGfm]}
              components={{
                a: ({ href, children }) => (
                  <a href={href} target="_blank" rel="noreferrer">
                    {children}
                  </a>
                ),
                // Local pictures would need the token: show their text instead
                img: ({ alt }) => <span className="fv-img-alt">[{alt || t("gambar")}]</span>,
              }}
            >
              {text.content}
            </ReactMarkdown>
            {text.truncated && <p className="fv-cut">{t("\n… (dipotong)")}</p>}
          </div>
        )
      ) : showsText ? (
        text &&
        (text.binary ? (
          <ExternalCard path={path} desktop={Boolean(desktop)} onOpen={openInApp} onDownload={canDownload ? download : undefined} binary />
        ) : (
          <pre className="rp-preview">
            {text.content}
            {text.truncated ? t("\n… (dipotong)") : ""}
          </pre>
        ))
      ) : kind === "image" ? (
        objectUrl && (
          <div className="fv-media">
            <img src={objectUrl} alt={baseName(path)} />
          </div>
        )
      ) : kind === "media" ? (
        objectUrl && (
          <div className="fv-media">
            {/\.(mp3|wav|ogg|m4a)$/i.test(path) ? <audio src={objectUrl} controls /> : <video src={objectUrl} controls />}
          </div>
        )
      ) : (
        <ExternalCard path={path} desktop={Boolean(desktop)} onOpen={openInApp} onDownload={canDownload ? download : undefined} />
      )}
    </div>
  );
}

/** Office files, PDFs and other files the panel cannot show: open them in their own program or download them. */
function ExternalCard({
  path,
  desktop,
  onOpen,
  onDownload,
  binary,
}: {
  path: string;
  desktop: boolean;
  onOpen: () => void;
  onDownload?: () => void;
  binary?: boolean;
}) {
  const openable = desktop && canOpenExternally(path);
  return (
    <div className="fv-external">
      <IconFile size={34} className="fv-external-icon" />
      <div className="fv-external-name">{baseName(path)}</div>
      <div className="fv-external-hint">
        {binary
          ? t("File biner — tidak bisa ditampilkan.")
          : openable
            ? t("File ini dibuka di aplikasinya sendiri.")
            : desktop
              ? t("Program dan skrip tidak dijalankan dari sini. Buka foldernya kalau perlu.")
              : onDownload
                ? t("Pratinjau belum tersedia untuk file ini. Unduh untuk membukanya.")
                : t("Pratinjau belum tersedia untuk file ini. Buka di PC.")}
      </div>
      {openable && (
        <button type="button" className="btn-primary fv-external-btn" onClick={onOpen}>
          <IconExternal size={14} />
          <span>{t("Buka di aplikasi")}</span>
        </button>
      )}
      {!desktop && onDownload && (
        <button type="button" className="btn-secondary fv-external-btn" onClick={onDownload}>
          <IconDownload size={14} />
          <span>{t("Unduh")}</span>
        </button>
      )}
    </div>
  );
}
