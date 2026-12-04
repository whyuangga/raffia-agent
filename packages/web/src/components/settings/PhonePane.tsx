/**
 * Settings → Phone access: turn phone access on (desktop app), see whether Tailscale is installed/connected,
 * and connect the phone app by scanning a QR code (server address + Access Token).
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type { NetworkAddress, NetworkInfo } from "@raffia/shared";
import { getAuthToken, getNetworkInfo } from "../../api";
import { desktopPhone, type DesktopPhoneState } from "../../desktop";
import { t, type TKey } from "../../i18n";
import { connectLink, qrPath } from "../../phone";
import { IconCheck, IconCopy, IconExternal, IconEye, IconEyeOff, IconQr, IconRefresh } from "../icons";

/** Settings reopens on this tab after the desktop app restarts its server (the window reloads). */
export const REOPEN_KEY = "raffia.reopenSettings";

const TAILSCALE_DOWNLOAD = "https://tailscale.com/download";
const TAILSCALE_ANDROID = "https://play.google.com/store/apps/details?id=com.tailscale.ipn";

function addressLabel(a: NetworkAddress): string {
  if (a.kind === "tailscale") return "Tailscale";
  if (a.kind === "tailscale-dns") return t("Tailscale (nama)");
  return a.iface ? `${t("Wi-Fi / LAN")} · ${a.iface}` : t("Wi-Fi / LAN");
}

function CopyBtn({ text, label }: { text: string; label?: string }) {
  const [done, setDone] = useState(false);
  return (
    <button
      type="button"
      className="ghost-icon"
      title={label ?? t("Salin")}
      aria-label={label ?? t("Salin")}
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => {
          setDone(true);
          setTimeout(() => setDone(false), 1400);
        });
      }}
    >
      {done ? <IconCheck size={15} /> : <IconCopy size={15} />}
    </button>
  );
}

export default function PhonePane() {
  const phone = desktopPhone();
  const [net, setNet] = useState<NetworkInfo | null>(null);
  const [desk, setDesk] = useState<DesktopPhoneState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [pick, setPick] = useState(0);
  const [showQr, setShowQr] = useState(false);
  const [showToken, setShowToken] = useState(false);

  const load = useCallback(
    async (refresh = false) => {
      setLoading(true);
      setError(null);
      try {
        const [n, d] = await Promise.all([getNetworkInfo(refresh), phone ? phone.get().catch(() => null) : Promise.resolve(null)]);
        setNet(n);
        setDesk(d);
      } catch (e) {
        setError((e as Error).message);
      } finally {
        setLoading(false);
      }
    },
    [phone]
  );

  useEffect(() => {
    void load();
  }, [load]);

  const token = desk ? desk.token : getAuthToken();
  const open = desk ? desk.lan : Boolean(net?.reachable);
  const addresses = net?.addresses ?? [];
  const chosen = addresses[Math.min(pick, Math.max(0, addresses.length - 1))];
  const link = chosen ? connectLink(chosen.url, token) : "";
  const qr = useMemo(() => (link && showQr ? qrPath(link) : null), [link, showQr]);

  const setLan = async (on: boolean) => {
    if (!phone) return;
    setBusy(true);
    sessionStorage.setItem(REOPEN_KEY, "phone");
    const changed = await phone.setLan(on).catch(() => false);
    // Changed → the server restarts and this window reloads (Settings reopens here)
    if (!changed) {
      sessionStorage.removeItem(REOPEN_KEY);
      setBusy(false);
    }
  };

  const resetToken = async () => {
    if (!phone) return;
    setBusy(true);
    sessionStorage.setItem(REOPEN_KEY, "phone");
    const changed = await phone.resetToken().catch(() => false);
    if (!changed || !desk?.lan) {
      sessionStorage.removeItem(REOPEN_KEY);
      setBusy(false);
      if (changed) void load();
    }
  };

  const ts = net?.tailscale;
  const tsState: { dot: string; label: TKey } = !ts
    ? { dot: "unknown", label: "Memeriksa…" }
    : ts.running
      ? { dot: "ok", label: "Tersambung" }
      : ts.installed
        ? { dot: "error", label: "Belum tersambung" }
        : { dot: "off", label: "Belum terpasang" };

  return (
    <div className="pane phone-pane">
      <header className="pane-head">
        <h2>{t("Akses dari HP")}</h2>
        <p>{t("Pakai Raffia dari HP: lewat Wi-Fi yang sama, atau dari mana saja dengan Tailscale.")}</p>
      </header>

      {error && <div className="pane-notice err">{error}</div>}

      {/* 1 · On / off */}
      <section className="pane-card">
        <div className="pane-card-head">
          <div>
            <div className="pane-card-title">{t("Izinkan HP terhubung")}</div>
            <div className="pane-card-sub">
              {phone
                ? desk?.lan
                  ? t("Nyala — HP bisa terhubung dengan Access Token. Windows mungkin minta izin Firewall: pilih Allow untuk Private.")
                  : t("Mati — Raffia hanya bisa dibuka dari PC ini.")
                : net && !net.reachable
                  ? t("Server hanya menerima koneksi dari PC ini (RAFFIA_HOST={bind}). Hapus RAFFIA_HOST atau isi 0.0.0.0 di .env, lalu jalankan ulang.", { bind: net.bind })
                  : t("Server menerima koneksi dari jaringan.")}
            </div>
          </div>
          {phone && desk && (
            <button type="button" className={desk.lan ? "btn-secondary" : "btn-primary"} disabled={busy} onClick={() => void setLan(!desk.lan)}>
              {busy ? t("Sebentar…") : desk.lan ? t("Matikan") : t("Nyalakan")}
            </button>
          )}
        </div>
        {!phone && net?.reachable && !net.authRequired && (
          <div className="pane-notice err">{t("Tanpa Access Token: siapa pun di jaringan yang sama bisa memakai Raffia di PC ini. Isi RAFFIA_AUTH_TOKEN di .env.")}</div>
        )}
      </section>

      {/* 2 · Tailscale */}
      <section className="pane-card">
        <div className="pane-card-head">
          <div>
            <div className="pane-card-title">Tailscale</div>
            <div className="pane-card-sub">{t("Jaringan pribadi gratis: HP tersambung ke PC dari mana saja (data seluler juga), tanpa harus satu Wi-Fi.")}</div>
          </div>
          <span className="phone-status">
            <span className={`status-dot ${tsState.dot}`} />
            {t(tsState.label)}
            <button type="button" className="ghost-icon" title={t("Periksa lagi")} aria-label={t("Periksa lagi")} disabled={loading} onClick={() => void load(true)}>
              <IconRefresh size={15} className={loading ? "spin" : undefined} />
            </button>
          </span>
        </div>
        {ts && !ts.installed && (
          <div className="set-row">
            <span className="pane-card-sub">{t("Tailscale belum terpasang di PC ini.")}</span>
            <a className="btn-secondary" href={TAILSCALE_DOWNLOAD} target="_blank" rel="noreferrer">
              {t("Download Tailscale")} <IconExternal size={13} />
            </a>
          </div>
        )}
        {ts && ts.installed && !ts.running && (
          <div className="pane-notice">{t("Tailscale sudah terpasang tapi belum tersambung. Buka aplikasi Tailscale di PC, login, lalu pilih Connect — kemudian tekan Periksa lagi.")}</div>
        )}
        {ts?.running && (
          <>
            {ts.ip && (
              <div className="kv">
                <span>{t("Alamat Tailscale")}</span>
                <span className="mono-xs phone-kv">
                  {ts.ip} <CopyBtn text={ts.ip} />
                </span>
              </div>
            )}
            {ts.dnsName && (
              <div className="kv">
                <span>{t("Nama MagicDNS")}</span>
                <span className="mono-xs phone-kv">
                  {ts.dnsName} <CopyBtn text={ts.dnsName} />
                </span>
              </div>
            )}
          </>
        )}
      </section>

      {/* 3 · Connect the phone */}
      <section className="pane-card">
        <div className="pane-card-title">{t("Hubungkan HP")}</div>
        {!open ? (
          <div className="pane-card-sub">{phone ? t("Nyalakan Izinkan HP terhubung dulu.") : t("Server ini belum menerima koneksi dari jaringan.")}</div>
        ) : !addresses.length ? (
          <div className="pane-card-sub">{loading ? t("Memeriksa…") : t("PC ini belum terhubung ke jaringan (Wi-Fi, kabel, atau Tailscale).")}</div>
        ) : (
          <>
            <div className="pane-card-sub">{t("Pilih alamat, lalu pindai QR code-nya dari aplikasi Raffia di HP.")}</div>
            <div className="phone-addrs" role="radiogroup" aria-label={t("Alamat PC")}>
              {addresses.map((a, i) => (
                <button
                  key={a.host}
                  type="button"
                  role="radio"
                  aria-checked={chosen === a}
                  className={`phone-addr ${chosen === a ? "active" : ""}`}
                  onClick={() => setPick(i)}
                >
                  <span className="phone-addr-label">{addressLabel(a)}</span>
                  <span className="mono-xs">{a.host}</span>
                </button>
              ))}
            </div>

            <div className="phone-connect">
              <div className="phone-qr">
                {qr ? (
                  <svg viewBox={`0 0 ${qr.size} ${qr.size}`} shapeRendering="crispEdges" role="img" aria-label={t("QR code koneksi")}>
                    <rect width={qr.size} height={qr.size} fill="#fff" />
                    <path d={qr.d} fill="#000" />
                  </svg>
                ) : (
                  <button type="button" className="phone-qr-reveal" onClick={() => setShowQr(true)}>
                    <IconQr size={28} />
                    <span>{t("Tampilkan QR code")}</span>
                  </button>
                )}
              </div>
              <div className="phone-connect-info">
                <ol className="phone-steps">
                  <li>{t("Di HP, buka aplikasi Raffia.")}</li>
                  <li>{t("Ketuk Pindai QR (layar awal, atau Settings → General).")}</li>
                  <li>{t("Arahkan kamera ke QR code ini.")}</li>
                </ol>
                <div className="pane-card-sub">
                  {chosen?.kind === "lan"
                    ? t("HP harus tersambung ke Wi-Fi yang sama dengan PC.")
                    : t("HP juga harus tersambung ke Tailscale dengan akun yang sama. Bisa dipakai dari mana saja.")}
                </div>
                <div className="kv">
                  <span>Server URL</span>
                  <span className="mono-xs phone-kv">
                    {chosen?.url} <CopyBtn text={chosen?.url ?? ""} />
                  </span>
                </div>
                {token && (
                  <div className="kv">
                    <span>Access Token</span>
                    <span className="mono-xs phone-kv">
                      {showToken ? token : "••••••••••••"}
                      <button
                        type="button"
                        className="ghost-icon"
                        aria-label={showToken ? t("Sembunyikan") : t("Tampilkan")}
                        title={showToken ? t("Sembunyikan") : t("Tampilkan")}
                        onClick={() => setShowToken((v) => !v)}
                      >
                        {showToken ? <IconEyeOff size={15} /> : <IconEye size={15} />}
                      </button>
                      <CopyBtn text={token} />
                    </span>
                  </div>
                )}
                <div className="set-row">
                  <button
                    type="button"
                    className="btn-secondary"
                    onClick={() => void navigator.clipboard?.writeText(link)}
                    title={t("Untuk ditempel di aplikasi Raffia di HP (Pindai QR → tempel tautan)")}
                  >
                    {t("Salin tautan")}
                  </button>
                  {qr && (
                    <button type="button" className="text-btn" onClick={() => setShowQr(false)}>
                      {t("Sembunyikan QR")}
                    </button>
                  )}
                  {phone && desk?.lan && (
                    <button type="button" className="text-btn danger" disabled={busy} onClick={() => void resetToken()}>
                      {t("Ganti token")}
                    </button>
                  )}
                </div>
                {token ? (
                  <div className="pane-card-sub phone-warn">{t("QR ini berisi Access Token. Jangan dibagikan — siapa pun yang memilikinya bisa menjalankan perintah di PC kamu.")}</div>
                ) : null}
              </div>
            </div>
          </>
        )}
      </section>

      {/* 4 · Guide */}
      <section className="pane-card">
        <details className="phone-guide">
          <summary className="pane-card-title">{t("Cara pakai Tailscale (sekali saja)")}</summary>
          <ol className="phone-steps">
            <li>
              {t("Di PC: pasang Tailscale dari tailscale.com/download, lalu login (Google/Microsoft/GitHub).")}{" "}
              <a className="inline-link" href={TAILSCALE_DOWNLOAD} target="_blank" rel="noreferrer">
                tailscale.com/download
              </a>
            </li>
            <li>
              {t("Di HP: pasang Tailscale dari Play Store, lalu login dengan akun yang sama.")}{" "}
              <a className="inline-link" href={TAILSCALE_ANDROID} target="_blank" rel="noreferrer">
                Play Store
              </a>
            </li>
            <li>{t("Pastikan keduanya Connected di aplikasi Tailscale, lalu tekan Periksa lagi di atas.")}</li>
            <li>{t("Nyalakan Izinkan HP terhubung, pilih alamat Tailscale, lalu pindai QR code dari aplikasi Raffia di HP.")}</li>
          </ol>
          <div className="pane-card-title phone-guide-sub">{t("Kalau HP tidak bisa terhubung")}</div>
          <ul className="phone-steps">
            <li>{t("Windows Firewall: saat diminta, pilih Allow. Kalau terlewat, buka Windows Security → Firewall → Allow an app, lalu centang Raffia.")}</li>
            <li>{t("Pastikan Tailscale di HP menyala (ikon kunci/VPN tampil) dan PC tidak sedang sleep.")}</li>
            <li>{t("Nama MagicDNS tidak bisa dibuka? Pakai alamat Tailscale (100.x.x.x).")}</li>
            <li>{t("Tailscale gratis untuk pemakaian pribadi (sampai 6 pengguna, jumlah perangkat tidak dibatasi).")}</li>
          </ul>
        </details>
      </section>
    </div>
  );
}
