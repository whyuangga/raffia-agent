import { useEffect, useMemo, useRef, useState } from "react";
import { PROVIDER_PRESETS, type ProviderInfo, type ProviderPreset, type ProviderTestResult } from "@raffia/shared";
import { createProvider, deleteProvider, testProvider, updateProvider } from "../../api";
import {
  IconCheck,
  IconChevronLeft,
  IconExternal,
  IconEye,
  IconEyeOff,
  IconPlus,
  IconRefresh,
  IconSearch,
  IconX,
} from "../icons";
import { t, tMaybe, tx } from "../../i18n";
import { useBackLayer } from "../../back";

interface Props {
  providers: ProviderInfo[];
  onChanged: () => Promise<void> | void;
}

type View =
  | { kind: "list" }
  | { kind: "presets" }
  | { kind: "edit"; preset?: ProviderPreset; provider?: ProviderInfo };

const presetById = (id: string) => PROVIDER_PRESETS.find((x) => x.id === id);

function hostOf(url: string) {
  try {
    const u = new URL(url);
    return u.host + (u.pathname !== "/" ? u.pathname : "");
  } catch {
    return url;
  }
}

export default function ModelsPane({ providers, onChanged }: Props) {
  const [view, setView] = useState<View>({ kind: "list" });
  // Back from a sub-page (add / edit) returns to the list before it closes Settings
  useBackLayer(view.kind !== "list", () => setView({ kind: "list" }));
  const [confirmDelete, setConfirmDelete] = useState<string | null>(null);
  const [checking, setChecking] = useState<string | null>(null);

  const remove = async (id: string) => {
    await deleteProvider(id).catch(() => undefined);
    setConfirmDelete(null);
    await onChanged();
  };

  const recheck = async (prov: ProviderInfo) => {
    setChecking(prov.id);
    await testProvider({ providerId: prov.id }).catch(() => undefined);
    setChecking(null);
    await onChanged();
  };

  if (view.kind === "presets") {
    return (
      <div className="pane">
        <header className="pane-head with-back">
          <button type="button" className="back-link" onClick={() => setView({ kind: "list" })}>
            <IconChevronLeft size={15} /> Models
          </button>
          <h2>{t("Tambah provider")}</h2>
          <p>{t("Pilih layanan — base URL sudah terisi, tinggal tempel API key.")}</p>
        </header>
        <div className="preset-grid">
          {PROVIDER_PRESETS.map((pr) => (
            <button key={pr.id} type="button" className="preset-card" onClick={() => setView({ kind: "edit", preset: pr })}>
              <span className="preset-avatar" aria-hidden="true">
                {pr.name.slice(0, 1)}
              </span>
              <span className="preset-text">
                <strong>{pr.name}</strong>
                <small>{tMaybe(pr.hint)}</small>
              </span>
              {!pr.keyRequired && <span className="badge">{t("Lokal")}</span>}
            </button>
          ))}
        </div>
      </div>
    );
  }

  if (view.kind === "edit") {
    return (
      <ProviderEditor
        preset={view.preset}
        provider={view.provider}
        onBack={() => setView(view.provider ? { kind: "list" } : view.preset ? { kind: "presets" } : { kind: "list" })}
        onSaved={async () => {
          await onChanged();
          setView({ kind: "list" });
        }}
      />
    );
  }

  return (
    <div className="pane">
      <header className="pane-head">
        <h2>Models</h2>
        <p>{t("Masukkan API key untuk memakai model dari provider berikut. Semua endpoint OpenAI-compatible didukung.")}</p>
      </header>

      <div className="provider-list">
        {providers.length === 0 && (
          <div className="pane-empty">
            {t("Belum ada provider. Tambahkan satu untuk mulai memilih model di composer.")}
          </div>
        )}
        {providers.map((prov) => {
          const preset = presetById(prov.kind);
          const badge = prov.kind === "env" ? ".env" : prov.kind === "custom" ? "Custom" : null;
          const dot = !prov.enabled ? "off" : prov.status;
          return (
            <div key={prov.id} className={`provider-row ${prov.enabled ? "" : "disabled"}`}>
              <div className="provider-main">
                <div className="provider-name-line">
                  <span className="provider-name">{prov.name}</span>
                  {badge && <span className="badge">{badge}</span>}
                  {preset && preset.name !== prov.name && <span className="badge">{preset.name}</span>}
                  <span
                    className={`status-dot ${dot}`}
                    title={
                      !prov.enabled
                        ? t("Nonaktif")
                        : prov.status === "ok"
                          ? `${t("Terhubung")}${prov.statusMessage ? ` · ${prov.statusMessage}` : ""}`
                          : prov.status === "error"
                            ? prov.statusMessage ?? t("Gagal terhubung")
                            : t("Belum dites")
                    }
                  />
                </div>
                <div className="provider-sub mono-xs">
                  {hostOf(prov.baseUrl)}
                  {" · "}
                  {t("{n} model", { n: prov.models.length })}
                  {prov.hasApiKey ? ` · ${prov.apiKeyHint}` : t(" · tanpa key")}
                </div>
                {prov.status === "error" && prov.statusMessage && (
                  <div className="provider-error">{prov.statusMessage}</div>
                )}
              </div>
              <div className="provider-actions">
                {confirmDelete === prov.id ? (
                  <>
                    <span className="confirm-text">{t("Hapus?")}</span>
                    <button type="button" className="pill-btn" onClick={() => setConfirmDelete(null)}>
                      {t("Batal")}
                    </button>
                    <button type="button" className="pill-btn danger-solid" onClick={() => remove(prov.id)}>
                      {t("Hapus")}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="ghost-icon sm"
                      title={t("Tes koneksi")}
                      aria-label={t("Tes koneksi {name}", { name: prov.name })}
                      onClick={() => recheck(prov)}
                      disabled={checking === prov.id}
                    >
                      {checking === prov.id ? <span className="spinner" /> : <IconRefresh size={14} />}
                    </button>
                    {!prov.readOnly && (
                      <>
                        <button type="button" className="pill-btn" onClick={() => setView({ kind: "edit", provider: prov })}>
                          {t("Ubah")}
                        </button>
                        <button type="button" className="text-btn danger" onClick={() => setConfirmDelete(prov.id)}>
                          {t("Hapus")}
                        </button>
                      </>
                    )}
                  </>
                )}
              </div>
            </div>
          );
        })}

        <div className="provider-add">
          <button type="button" className="dashed-btn" onClick={() => setView({ kind: "presets" })}>
            <IconPlus size={15} /> {t("Tambah provider")}
          </button>
          <button type="button" className="dashed-btn" onClick={() => setView({ kind: "edit" })}>
            <IconPlus size={15} /> {t("Tambah provider custom")}
          </button>
        </div>
        {providers.some((x) => x.readOnly) && (
          <p className="pane-note">{tx("Provider {env} diatur lewat LLM_BASE_URL dan LLM_API_KEY di file .env.", { env: <span className="mono-xs">.env</span> })}</p>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------

interface EditorProps {
  preset?: ProviderPreset;
  provider?: ProviderInfo;
  onBack: () => void;
  onSaved: () => Promise<void>;
}

function ProviderEditor({ preset, provider, onBack, onSaved }: EditorProps) {
  const editing = Boolean(provider);
  const effectivePreset = preset ?? (provider ? presetById(provider.kind) : undefined);
  const [name, setName] = useState(provider?.name ?? preset?.name ?? "");
  const [baseUrl, setBaseUrl] = useState(provider?.baseUrl ?? preset?.baseUrl ?? "");
  const [apiKey, setApiKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [models, setModels] = useState<string[]>(provider?.models ?? []);
  const [modelInput, setModelInput] = useState("");
  const [available, setAvailable] = useState<string[] | null>(null);
  const [filter, setFilter] = useState("");
  const [testing, setTesting] = useState(false);
  const [test, setTest] = useState<ProviderTestResult | null>(null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const rootRef = useRef<HTMLFormElement>(null);

  const keyRequired = effectivePreset ? effectivePreset.keyRequired : false;
  const isCustom = !effectivePreset;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onBack();
      }
    };
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [onBack]);

  const addModel = (raw: string) => {
    const ids = raw
      .split(/[,\n]/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (!ids.length) return;
    setModels((prev) => Array.from(new Set([...prev, ...ids])));
    setModelInput("");
  };

  const toggleModel = (m: string) =>
    setModels((prev) => (prev.includes(m) ? prev.filter((x) => x !== m) : [...prev, m]));

  const runTest = async () => {
    setTesting(true);
    setError(null);
    setTest(null);
    try {
      const res = await testProvider(
        editing && !apiKey && baseUrl === provider!.baseUrl
          ? { providerId: provider!.id }
          : editing && !apiKey
            ? { providerId: provider!.id, baseUrl }
            : { baseUrl, apiKey }
      );
      setTest(res);
      if (res.ok && res.models.length) {
        setAvailable(res.models);
        // Fresh provider with nothing picked yet: preselect nothing, but show the list.
      }
    } catch (e) {
      setTest({ ok: false, models: [], error: (e as Error).message });
    } finally {
      setTesting(false);
    }
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    if (modelInput.trim()) addModel(modelInput);
    setSaving(true);
    setError(null);
    const finalModels = Array.from(new Set([...models, ...modelInput.split(/[,\n]/).map((s) => s.trim()).filter(Boolean)]));
    try {
      let saved: ProviderInfo;
      if (editing) {
        saved = await updateProvider(provider!.id, {
          name,
          baseUrl,
          models: finalModels,
          ...(apiKey ? { apiKey } : {}),
        });
      } else {
        saved = await createProvider({
          name,
          baseUrl,
          apiKey,
          models: finalModels,
          kind: effectivePreset?.id ?? "custom",
        });
      }
      // Record a status dot right away (best effort).
      await testProvider({ providerId: saved.id }).catch(() => undefined);
      await onSaved();
    } catch (err) {
      setError((err as Error).message);
      setSaving(false);
    }
  };

  const filteredAvailable = useMemo(() => {
    if (!available) return [];
    const q = filter.trim().toLowerCase();
    return q ? available.filter((m) => m.toLowerCase().includes(q)) : available;
  }, [available, filter]);

  const canSave = name.trim() && baseUrl.trim() && (editing || !keyRequired || apiKey.trim()) && !saving;

  return (
    <form className="pane" onSubmit={save} ref={rootRef}>
      <header className="pane-head with-back">
        <button type="button" className="back-link" onClick={onBack}>
          <IconChevronLeft size={15} /> {editing ? "Models" : effectivePreset ? t("Tambah provider") : "Models"}
        </button>
        <h2>{editing ? t("Ubah {name}", { name: provider!.name }) : isCustom ? t("Tambah provider custom") : t("Hubungkan {name}", { name: effectivePreset!.name })}</h2>
        <p>
          {isCustom
            ? t("Endpoint apa pun yang OpenAI-compatible: vLLM, LiteLLM, oMLX, OmniRoute, server di LAN/Tailscale, dan lainnya.")
            : tMaybe(effectivePreset!.hint)}
        </p>
      </header>

      <section className="pane-card">
        <label className="form-field">
          <span>{t("Nama")}</span>
          <input className="field" value={name} onChange={(e) => setName(e.target.value)} placeholder={t("cth: oMLX (Mac Studio)")} required />
        </label>
        <label className="form-field">
          <span>Base URL</span>
          <input
            className="field mono-input"
            value={baseUrl}
            onChange={(e) => setBaseUrl(e.target.value)}
            placeholder="http://192.168.1.20:8080/v1"
            inputMode="url"
            required
          />
          <small>{t("Endpoint sampai /v1 — Raffia memanggil /chat/completions dan /models di bawahnya.")}</small>
        </label>
        <label className="form-field">
          <span className="form-field-row">
            API key {keyRequired ? "" : <em>{t("(opsional)")}</em>}
            {effectivePreset?.keyUrl && (
              <a href={effectivePreset.keyUrl} target="_blank" rel="noreferrer" className="inline-link">
                {t("Dapatkan API key")} <IconExternal size={12} />
              </a>
            )}
          </span>
          <div className="field-with-btn">
            <input
              className="field mono-input"
              type={showKey ? "text" : "password"}
              value={apiKey}
              onChange={(e) => setApiKey(e.target.value)}
              placeholder={
                editing && provider!.hasApiKey ? t("Tersimpan ({hint}) — kosongkan agar tetap", { hint: provider!.apiKeyHint ?? "" }) : "sk-…"
              }
              autoComplete="off"
              spellCheck={false}
            />
            <button
              type="button"
              className="ghost-icon"
              onClick={() => setShowKey((s) => !s)}
              aria-label={showKey ? t("Sembunyikan key") : t("Tampilkan key")}
            >
              {showKey ? <IconEyeOff size={15} /> : <IconEye size={15} />}
            </button>
          </div>
          <small>{t("Disimpan di server agent kamu (SQLite), tidak pernah dikirim balik ke browser.")}</small>
        </label>
        <div className="set-row">
          <button type="button" className="btn-secondary" onClick={runTest} disabled={testing || !baseUrl.trim()}>
            {testing ? (
              <>
                <span className="spinner" /> {t("Mengetes…")}
              </>
            ) : (
              t("Tes koneksi & ambil model")
            )}
          </button>
          {test && (
            <span className={`conn-status ${test.ok ? "ok" : "err"}`}>
              {test.ok ? t("Terhubung · {ms} ms · {n} model", { ms: test.latencyMs ?? 0, n: test.models.length }) : test.error}
            </span>
          )}
        </div>
      </section>

      <section className="pane-card">
        <div className="pane-card-head">
          <div>
            <div className="pane-card-title">Model</div>
            <div className="pane-card-sub">{t("Model yang muncul di pemilih model composer.")}</div>
          </div>
          {models.length > 0 && (
            <button type="button" className="text-btn" onClick={() => setModels([])}>
              {t("Kosongkan")}
            </button>
          )}
        </div>
        {models.length > 0 && (
          <div className="chip-list">
            {models.map((m) => (
              <span key={m} className="model-chip mono-xs">
                {m}
                <button type="button" onClick={() => toggleModel(m)} aria-label={t("Hapus {name}", { name: m })}>
                  <IconX size={11} />
                </button>
              </span>
            ))}
          </div>
        )}
        <div className="field-with-btn">
          <input
            className="field mono-input"
            value={modelInput}
            onChange={(e) => setModelInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") {
                e.preventDefault();
                addModel(modelInput);
              }
            }}
            placeholder={t("Ketik model ID lalu Enter (pisahkan dengan koma)")}
          />
          <button type="button" className="btn-secondary" onClick={() => addModel(modelInput)} disabled={!modelInput.trim()}>
            {t("Tambah")}
          </button>
        </div>

        {available && (
          <div className="available-models">
            <div className="available-head">
              <div className="model-search boxed">
                <IconSearch size={13} />
                <input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder={t("Cari di {n} model…", { n: available.length })} />
              </div>
              {filteredAvailable.length > 0 && filteredAvailable.length <= 50 && (
                <button
                  type="button"
                  className="text-btn"
                  onClick={() => setModels((prev) => Array.from(new Set([...prev, ...filteredAvailable])))}
                >
                  {t("Pilih semua")}
                </button>
              )}
            </div>
            <div className="available-list">
              {filteredAvailable.slice(0, 300).map((m) => {
                const on = models.includes(m);
                return (
                  <button key={m} type="button" className={`available-item ${on ? "on" : ""}`} onClick={() => toggleModel(m)}>
                    <span className="check-box">{on && <IconCheck size={11} />}</span>
                    <span className="mono-xs">{m}</span>
                  </button>
                );
              })}
              {filteredAvailable.length === 0 && <div className="model-none">{t("Tidak ada model yang cocok.")}</div>}
            </div>
          </div>
        )}
        {!available && models.length === 0 && (
          <p className="pane-note">{t("Tip: klik “Tes koneksi & ambil model” untuk memilih dari daftar model provider.")}</p>
        )}
      </section>

      {error && <div className="form-error">{error}</div>}

      <div className="pane-footer">
        <button type="button" className="btn-secondary" onClick={onBack}>
          {t("Batal")}
        </button>
        <button type="submit" className="btn-primary" disabled={!canSave}>
          {saving ? t("Menyimpan…") : editing ? t("Simpan") : t("Tambah provider")}
        </button>
      </div>
    </form>
  );
}
