import { useEffect, useState } from "react";
import { DEFAULT_SHORTCUTS, type ShortcutActionId, type ShortcutMap } from "@raffia/shared";
import { desktopBridge } from "../../desktop";
import { t, tk, type TKey } from "../../i18n";
import { eventToCombo, loadShortcuts, saveShortcuts } from "../../shortcuts";

const ROWS: { id: ShortcutActionId; label: TKey; desc: TKey }[] = [
  {
    id: "quickLauncher",
    label: tk("Peluncur cepat"),
    desc: tk("Buka kotak kecil dari mana saja untuk mulai tugas baru atau melihat sesi yang sedang jalan"),
  },
  { id: "newChat", label: tk("Percakapan baru"), desc: tk("Mulai sesi chat baru di workspace aktif") },
  { id: "searchChat", label: tk("Cari di chat"), desc: tk("Temukan kata di dalam percakapan yang sedang dibuka") },
  { id: "splitChat", label: tk("Buka chat berdampingan"), desc: tk("Tampilkan 2 sampai 4 sesi sekaligus dalam satu jendela") },
  { id: "toggleSidebar", label: tk("Buka / tutup daftar sesi"), desc: tk("Sembunyikan atau tampilkan panel kiri") },
  { id: "toggleRightPanel", label: tk("Buka / tutup panel kanan"), desc: tk("Sembunyikan atau tampilkan panel file, agent, dan terminal") },
  { id: "openSettings", label: tk("Buka Pengaturan"), desc: tk("Membuka jendela Settings") },
  { id: "cycleMode", label: tk("Ganti mode kerja"), desc: tk("Berpindah antara mode Agent, Rencana, dan Desain saat mengetik") },
  { id: "voicePtt", label: tk("Tekan untuk bicara"), desc: tk("Tahan tombol untuk merekam suara, lepas untuk mengirim") },
];

export default function ShortcutsPane() {
  const [map, setMap] = useState<ShortcutMap>(() => loadShortcuts());
  const [capturing, setCapturing] = useState<ShortcutActionId | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  useEffect(() => {
    if (!capturing) return;
    const onKey = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === "Escape") {
        setCapturing(null);
        return;
      }
      const combo = eventToCombo(e);
      if (!combo) return;
      const next: ShortcutMap = { ...map };
      let swappedWith: TKey | null = null;
      for (const r of ROWS) {
        if (r.id !== capturing && next[r.id].toLowerCase() === combo.toLowerCase()) {
          next[r.id] = "";
          swappedWith = r.label;
        }
      }
      next[capturing] = combo;
      setMap(next);
      saveShortcuts(next);
      if (capturing === "quickLauncher") {
        void desktopBridge()?.launcher?.setShortcut(combo);
      }
      setCapturing(null);
      setNotice(
        swappedWith
          ? t("Pintasan diset ke {combo} (dilepas dari “{other}” karena bentrok).", { combo, other: t(swappedWith) })
          : t("Pintasan disimpan: {combo}", { combo })
      );
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [capturing, map]);

  const resetOne = (id: ShortcutActionId) => {
    const def = DEFAULT_SHORTCUTS[id];
    const next: ShortcutMap = { ...map, [id]: def };
    setMap(next);
    saveShortcuts(next);
    if (id === "quickLauncher") void desktopBridge()?.launcher?.setShortcut(def);
    setNotice(null);
  };

  const resetAll = () => {
    const next = { ...DEFAULT_SHORTCUTS };
    setMap(next);
    saveShortcuts(next);
    void desktopBridge()?.launcher?.setShortcut(next.quickLauncher);
    setCapturing(null);
    setNotice(t("Semua pintasan dikembalikan ke bawaan."));
  };

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>{t("Pintasan keyboard")}</h2>
        <p>{t("Klik Ubah lalu tekan kombinasi tombol baru (misalnya Ctrl+Shift+K atau Alt+P). Tekan Esc saat merekam untuk membatalkan.")}</p>
      </header>

      {notice && <div className="pane-notice ok">{notice}</div>}

      <div className="set-row end" style={{ marginBottom: 10 }}>
        <button type="button" className="btn-secondary" onClick={resetAll}>
          {t("Kembalikan semua ke bawaan")}
        </button>
      </div>

      <div className="plugin-list">
        {ROWS.map((r) => {
          const val = map[r.id];
          const isDefault = val === DEFAULT_SHORTCUTS[r.id];
          const active = capturing === r.id;
          return (
            <div key={r.id} className="pane-card" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 12, padding: "12px 14px" }}>
              <div style={{ minWidth: 0 }}>
                <div style={{ fontWeight: 600, fontSize: 13.5 }}>{t(r.label)}</div>
                <div className="faint-text" style={{ fontSize: 12.5, marginTop: 2 }}>
                  {t(r.desc)}
                </div>
              </div>
              <div style={{ display: "flex", alignItems: "center", gap: 8, flexShrink: 0 }}>
                <kbd
                  className="mono-xs"
                  style={{
                    padding: "4px 9px",
                    borderRadius: 6,
                    border: "1px solid var(--border)",
                    background: active ? "var(--accent-soft, rgba(99,102,241,0.14))" : "var(--bg-elev)",
                    fontWeight: 600,
                  }}
                >
                  {active ? t("Tekan tombol…") : val || t("Nonaktif")}
                </kbd>
                <button
                  type="button"
                  className={active ? "btn-primary" : "btn-secondary"}
                  onClick={() => setCapturing(active ? null : r.id)}
                >
                  {active ? t("Batal") : t("Ubah")}
                </button>
                {!isDefault && (
                  <button type="button" className="btn-secondary" onClick={() => resetOne(r.id)}>
                    {t("Bawaan")}
                  </button>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
