import { useEffect, useRef, useState } from "react";
import type { DesktopUpdateState, UpdateInfo } from "@raffia/shared";
import { getUpdateInfo } from "../api";
import { desktopUpdate, selfUpdating } from "../desktop";
import { t } from "../i18n";
import { downloadAndInstall, installDownloaded, installMessage, type MobileDownload } from "../mobileUpdate";
import { IconDownload } from "./icons";

export type UpdateKind = "ready" | "downloading" | "available" | "idle";

/**
 * What the update button stands for right now (desktop in-app updates first, then the "new version" notice).
 * `phone`: the phone app's own APK download (null outside the phone app).
 */
export function updateKind(desk: DesktopUpdateState | null, info: UpdateInfo | null, phone: MobileDownload | null = null): UpdateKind {
  if (desk?.stage === "ready" && desk.version) return "ready";
  if (desk?.stage === "downloading" && desk.version) return "downloading";
  if (phone?.stage === "ready" && phone.version) return "ready";
  if (phone?.stage === "downloading") return "downloading";
  if (!selfUpdating(desk) && info?.available && info.latest) return "available";
  return "idle";
}

interface Props {
  desk: DesktopUpdateState | null;
  /** Phone app: its APK download (null elsewhere) */
  phoneDl?: MobileDownload | null;
  info: UpdateInfo | null;
  onInfo: (u: UpdateInfo) => void;
  onToast: (msg: string) => void;
}

/**
 * Top bar button (where "Share" used to be): a dot when a new version is there.
 * Click: install it (desktop, downloaded), open the download (browser / phone), or check for a new version.
 */
export default function UpdateButton({ desk, phoneDl = null, info, onInfo, onToast }: Props) {
  const [busy, setBusy] = useState(false);
  const kind = updateKind(desk, info, phoneDl);
  const phone = phoneDl !== null;
  const version = phone ? (phoneDl.version ?? info?.latest ?? "") : (desk?.version ?? "");
  const percent = phone ? phoneDl.percent : (desk?.percent ?? 0);
  const waiting = kind === "ready" && desk?.waiting === true;
  // The wait was cancelled (here, from the banner or from Settings): the button is free again
  const wasWaiting = useRef(false);
  const installing = desk?.installing === true;
  useEffect(() => {
    if (wasWaiting.current && !waiting && !installing) setBusy(false);
    wasWaiting.current = waiting;
  }, [waiting, installing]);

  const title = waiting
    ? t("Menunggu agent selesai, lalu restart untuk memasang versi {version} — klik untuk membatalkan", { version: desk!.version! })
    : kind === "ready"
      ? phone
        ? t("Versi {version} sudah diunduh — klik untuk memasangnya", { version })
        : t("Versi {version} siap — klik untuk restart dan memasangnya", { version })
      : kind === "downloading"
        ? t("Mengunduh versi {version}… {percent}%", { version, percent })
        : kind === "available"
          ? phone
            ? t("Versi {version} tersedia — klik untuk mengunduh dan memasang", { version: info!.latest! })
            : t("Versi {version} tersedia — klik untuk mengunduh", { version: info!.latest! })
          : t("Periksa update");

  const check = async () => {
    setBusy(true);
    try {
      if (selfUpdating(desk)) {
        const s = await desktopUpdate.check();
        if (s?.stage === "downloading" || s?.stage === "ready") onToast(t("Versi {version} ditemukan, sedang disiapkan", { version: s.version ?? "" }));
        else if (s?.stage === "error") onToast(t("Gagal memeriksa update"));
        else onToast(t("Raffia sudah versi terbaru ({version})", { version: s?.current ?? desk?.current ?? "" }));
        return;
      }
      const u = await getUpdateInfo(true);
      onInfo(u);
      if (u.available && u.latest) onToast(t("Versi {version} tersedia", { version: u.latest }));
      else if (u.error) onToast(t("Gagal memeriksa update"));
      else onToast(u.current ? t("Raffia sudah versi terbaru ({version})", { version: u.current }) : t("Raffia sudah versi terbaru"));
    } catch {
      onToast(t("Gagal memeriksa update"));
    } finally {
      setBusy(false);
    }
  };

  const onClick = async () => {
    if (waiting) {
      await desktopUpdate.cancelWait();
      setBusy(false);
      onToast(t("Restart dibatalkan. Versi baru dipasang saat Raffia ditutup."));
      return;
    }
    if (busy) return;
    if (phone && (kind === "ready" || kind === "available")) {
      // Phone app: download the APK (Android's download manager), then Android's "Install?" screen
      const r = kind === "ready" ? await installDownloaded() : info ? await downloadAndInstall(info) : null;
      const msg = r ? installMessage(r, version || null) : null;
      if (msg) onToast(msg);
      return;
    }
    if (kind === "ready") {
      // Spins while installing, or while it waits for the agent to finish (desk.waiting)
      setBusy(true);
      if (!(await desktopUpdate.restart())) {
        setBusy(false);
        onToast(t("Gagal memasang update"));
      }
    } else if (kind === "downloading") {
      onToast(title);
    } else if (kind === "available") {
      const url = info?.downloadUrl ?? info?.url;
      if (url) {
        // A real link click, like the banner's "Download" (opens the system browser in the phone app too)
        const a = document.createElement("a");
        a.href = url;
        a.target = "_blank";
        a.rel = "noreferrer";
        document.body.appendChild(a);
        a.click();
        a.remove();
      }
    } else {
      await check();
    }
  };

  return (
    <button
      type="button"
      className={`ghost-icon update-btn ${kind}`}
      onClick={onClick}
      title={title}
      aria-label={title}
      aria-busy={busy || waiting || undefined}
    >
      {busy || waiting ? <span className="spinner" /> : <IconDownload size={17} />}
      {(kind === "ready" || kind === "available") && <span className="update-dot" aria-hidden="true" />}
      {kind === "downloading" && (
        <span className="update-bar" aria-hidden="true">
          <span style={{ width: `${percent}%` }} />
        </span>
      )}
    </button>
  );
}
