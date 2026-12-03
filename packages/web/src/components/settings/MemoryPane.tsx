import { useCallback, useEffect, useState } from "react";
import type { MemoryItem, MemoryState } from "@rune/shared";
import { addMemory, clearMemory, deleteMemory, getMemory, setMemoryConfig, updateMemory } from "../../api";
import { IconBrain, IconMessage, IconPencil, IconPlus, IconSearch, IconTrash } from "../icons";
import { Toggle } from "./BuiltinSettings";

function when(ms: number): string {
  return new Date(ms).toLocaleDateString("id-ID", { day: "numeric", month: "short", year: "numeric" });
}

export default function MemoryPane() {
  const [state, setState] = useState<MemoryState | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ ok: boolean; text: string } | null>(null);
  const [draft, setDraft] = useState("");
  const [editing, setEditing] = useState<{ id: string; text: string } | null>(null);
  const [filter, setFilter] = useState("");
  const [confirmClear, setConfirmClear] = useState(false);

  const reload = useCallback(async () => {
    try {
      setState(await getMemory());
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, []);

  useEffect(() => {
    reload();
  }, [reload]);

  const act = async (fn: () => Promise<unknown>, ok?: string) => {
    setNotice(null);
    try {
      await fn();
      if (ok) setNotice({ ok: true, text: ok });
    } catch (e) {
      setNotice({ ok: false, text: (e as Error).message });
    }
    await reload();
  };

  const add = (e: React.FormEvent) => {
    e.preventDefault();
    const t = draft.trim();
    if (!t) return;
    act(async () => {
      await addMemory(t);
      setDraft("");
    });
  };

  const saveEdit = (m: MemoryItem) => {
    if (!editing) return;
    act(async () => {
      await updateMemory(m.id, editing.text);
      setEditing(null);
    });
  };

  const q = filter.trim().toLowerCase();
  const items = state ? (q ? state.items.filter((m) => m.text.toLowerCase().includes(q)) : state.items) : [];

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>Memori</h2>
        <p>
          Hal penting tentang kamu yang diingat Rune di semua chat: preferensi, perangkat, projek. Ingatan dikirim ke model bersama setiap
          pesan, jadi simpan yang singkat dan berguna. Password, token, dan API key otomatis ditolak.
        </p>
      </header>

      {notice && <div className={`pane-notice ${notice.ok ? "ok" : "err"}`}>{notice.text}</div>}
      {error && <div className="pane-notice err">{error}</div>}

      {state && (
        <section className="pane-card">
          <Toggle
            label="Pakai memori"
            hint="Matikan untuk chat tanpa ingatan sama sekali (daftar di bawah tetap tersimpan)."
            checked={state.enabled}
            onChange={(v) => act(() => setMemoryConfig({ enabled: v }))}
          />
          <Toggle
            label="Agent boleh menyimpan sendiri"
            hint={'Rune mencatat fakta yang tahan lama saat kamu menyebutkannya. Kalau mati, Rune hanya menyimpan saat kamu bilang "ingat …".'}
            checked={state.autoSave}
            onChange={(v) => act(() => setMemoryConfig({ autoSave: v }))}
          />
        </section>
      )}

      <form className="pane-card" onSubmit={add}>
        <div className="pane-card-title">Tambah ingatan</div>
        <div className="field-with-btn">
          <input
            className="field"
            placeholder="mis. Aku memakai Windows 11 dan PowerShell 7"
            value={draft}
            maxLength={500}
            onChange={(e) => setDraft(e.target.value)}
          />
          <button type="submit" className="btn-primary" disabled={!draft.trim()}>
            <IconPlus size={14} /> Simpan
          </button>
        </div>
        <div className="pane-card-sub memory-tip">
          <IconMessage size={13} /> Bisa juga lewat chat: <span className="mono-xs">“Ingat, aku lebih suka jawaban singkat”</span>.
        </div>
      </form>

      {state === null && !error ? (
        <div className="pane-empty">
          <span className="spinner" /> Memuat memori…
        </div>
      ) : state && state.items.length === 0 ? (
        <div className="pane-empty">Belum ada ingatan. Rune akan mulai mencatat saat kamu bercerita tentang dirimu atau setup-mu.</div>
      ) : (
        state && (
          <>
            <div className="memory-head">
              <span className="faint-text">{state.items.length} ingatan</span>
              {state.items.length > 6 && (
                <div className="model-search boxed memory-search">
                  <IconSearch size={14} />
                  <input placeholder="Saring…" value={filter} onChange={(e) => setFilter(e.target.value)} />
                </div>
              )}
              {confirmClear ? (
                <span className="memory-clear">
                  <span className="confirm-text">Hapus semua?</span>
                  <button type="button" className="pill-btn" onClick={() => setConfirmClear(false)}>
                    Batal
                  </button>
                  <button
                    type="button"
                    className="pill-btn danger-solid"
                    onClick={() => {
                      setConfirmClear(false);
                      act(clearMemory, "Semua ingatan dihapus.");
                    }}
                  >
                    Hapus semua
                  </button>
                </span>
              ) : (
                <button type="button" className="text-btn danger" onClick={() => setConfirmClear(true)}>
                  Hapus semua
                </button>
              )}
            </div>
            <div className={`memory-list ${state.enabled ? "" : "off"}`}>
              {items.map((m) => (
                <div key={m.id} className="memory-item">
                  <IconBrain size={15} className="memory-icon" />
                  {editing?.id === m.id ? (
                    <div className="memory-edit">
                      <textarea
                        className="field"
                        rows={2}
                        maxLength={500}
                        value={editing.text}
                        autoFocus
                        onChange={(e) => setEditing({ id: m.id, text: e.target.value })}
                        onKeyDown={(e) => {
                          if (e.key === "Enter" && !e.shiftKey) {
                            e.preventDefault();
                            saveEdit(m);
                          }
                          if (e.key === "Escape") {
                            e.preventDefault();
                            setEditing(null);
                          }
                        }}
                      />
                      <div className="set-row end">
                        <button type="button" className="btn-secondary" onClick={() => setEditing(null)}>
                          Batal
                        </button>
                        <button type="button" className="btn-primary" disabled={!editing.text.trim()} onClick={() => saveEdit(m)}>
                          Simpan
                        </button>
                      </div>
                    </div>
                  ) : (
                    <>
                      <div className="memory-body">
                        <div className="memory-text">{m.text}</div>
                        <div className="memory-meta mono-xs">
                          {m.source === "chat" ? "dari chat" : "ditulis manual"} · {when(m.updatedAt)} · {m.id}
                        </div>
                      </div>
                      <div className="memory-actions">
                        <button type="button" className="ghost-icon" title="Ubah" onClick={() => setEditing({ id: m.id, text: m.text })}>
                          <IconPencil size={14} />
                        </button>
                        <button type="button" className="ghost-icon danger" title="Hapus" onClick={() => act(() => deleteMemory(m.id))}>
                          <IconTrash size={14} />
                        </button>
                      </div>
                    </>
                  )}
                </div>
              ))}
              {items.length === 0 && <div className="pane-empty">Tidak ada yang cocok.</div>}
            </div>
          </>
        )
      )}
    </div>
  );
}
