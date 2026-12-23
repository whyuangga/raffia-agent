import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { CSSProperties } from "react";
import { modelSupportsTools, type ProviderInfo, type ThinkingLevel } from "@raffia/shared";
import { shortModelName } from "../format";
import { menuSide } from "../popover";
import { IconCheck, IconChevronDown, IconSearch, IconSettings } from "./icons";
import { t, type TKey } from "../i18n";
import { useBackLayer } from "../back";

export interface RecentModel {
  providerId: string;
  model: string;
}

export interface ModelSelectorProps {
  model: string;
  /** "" = .env provider */
  providerId: string;
  providers: ProviderInfo[];
  setModel: (model: string, providerId: string) => void;
  recentModels: RecentModel[];
  onManageProviders: () => void;
  /** Thinking level of the current model; absent = the model has no thinking control */
  thinking?: {
    level: ThinkingLevel;
    /** Levels this model takes ("auto" first) */
    levels: ThinkingLevel[];
    set: (level: ThinkingLevel) => void;
  };
}

/** Short label of each level (the menu buttons and the badge on the model button) */
export const THINKING_LABEL: Record<ThinkingLevel, TKey> = {
  auto: "Otomatis",
  off: "Mati",
  low: "Rendah",
  medium: "Menengah",
  high: "Tinggi",
};

interface Props extends ModelSelectorProps {
  placement?: "up" | "down";
}

const sameProvider = (a: string, b: string) => (a || "env") === (b || "env");

/** Search row + "Manage providers" + padding, i.e. everything but the model list */
const MENU_CHROME = 110;
/** The "Tingkat berpikir" row under the list (only for models that take it) */
const THINKING_ROW = 78;
const MENU_WIDTH = 330;

/** Touch screens: no auto-focus on the search box, or the keyboard pops up over the list */
const coarsePointer = () => typeof window !== "undefined" && window.matchMedia?.("(pointer: coarse)").matches;

export default function ModelSelector(p: Props) {
  const { model, providerId, providers, setModel, recentModels, placement = "up" } = p;
  const [open, setOpen] = useState(false);
  useBackLayer(open, () => setOpen(false));
  const [query, setQuery] = useState("");
  const [targetProvider, setTargetProvider] = useState(providerId);
  const wrapRef = useRef<HTMLDivElement>(null);
  const [side, setSide] = useState<"up" | "down">(placement);
  const [listMax, setListMax] = useState(300);
  /** Width and right offset that keep the menu inside narrow screens */
  const [box, setBox] = useState<{ width: number; right: number } | null>(null);

  const hasThinking = Boolean(model && p.thinking);

  // Measure before painting, so the menu never flashes on the wrong side
  useLayoutEffect(() => {
    if (!open || !wrapRef.current) return;
    const r = wrapRef.current.getBoundingClientRect();
    const above = r.top - 8;
    const below = window.innerHeight - r.bottom - 8;
    const s = menuSide(placement, above, below);
    setSide(s);
    setListMax(Math.max(120, Math.min(300, (s === "down" ? below : above) - MENU_CHROME - (hasThinking ? THINKING_ROW : 0))));
    // Anchored at the button's right edge; on a narrow phone it would stick out on the left
    const width = Math.min(MENU_WIDTH, window.innerWidth - 16);
    const overflow = 8 - (r.right - width);
    setBox({ width, right: overflow > 0 ? -overflow : 0 });
  }, [open, placement, hasThinking]);

  const usable = useMemo(() => providers.filter((x) => x.enabled), [providers]);
  const current = providers.find((x) => sameProvider(x.id, providerId));

  useEffect(() => {
    if (!open) return;
    setQuery("");
    // Typed model ids go to the current provider, or the first usable one.
    setTargetProvider(current ? current.id : usable[0]?.id ?? "");
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onDocClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDocClick);
      document.removeEventListener("keydown", onKey);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const q = query.trim().toLowerCase();
  const groups = usable
    .map((prov) => {
      const recentHere = recentModels.filter((r) => sameProvider(r.providerId, prov.id)).map((r) => r.model);
      const all = Array.from(new Set([...prov.models, ...recentHere]));
      return { prov, models: q ? all.filter((m) => m.toLowerCase().includes(q)) : all };
    })
    .filter((g) => g.models.length > 0 || !q);

  const pick = (m: string, pid: string) => {
    setModel(m, pid === "env" ? "" : pid);
    setOpen(false);
  };

  const label = model ? shortModelName(model) : t("Pilih model");
  const thinking = model ? p.thinking : undefined;
  const thinkingBadge = thinking && thinking.level !== "auto" ? t(THINKING_LABEL[thinking.level]) : "";

  return (
    <div className="model-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`model-trigger ${model ? "" : "unset"}`}
        onClick={() => setOpen((o) => !o)}
        title={
          model
            ? `${current?.name ?? "Provider"} · ${model}${thinkingBadge ? ` · ${t("Berpikir: {level}", { level: thinkingBadge })}` : ""}`
            : t("Pilih model")
        }
      >
        <span className="model-trigger-label">{label}</span>
        {thinkingBadge && <span className="model-thinking-badge">{thinkingBadge}</span>}
        <IconChevronDown size={13} />
      </button>

      {open && (
        <div className={`menu-pop model-pop ${side}`} style={{ "--model-list-max": `${listMax}px`, ...(box ? { width: box.width, maxWidth: box.width, right: box.right } : {}) } as CSSProperties}>
          {usable.length === 0 ? (
            <div className="model-empty">
              <strong>{t("Belum ada provider")}</strong>
              <span>{t("Tambahkan provider (OpenRouter, OpenAI, DeepSeek, Ollama, atau endpoint custom) untuk memilih model.")}</span>
              <button
                type="button"
                className="btn-primary"
                onClick={() => {
                  setOpen(false);
                  p.onManageProviders();
                }}
              >
                {t("Tambah provider")}
              </button>
            </div>
          ) : (
            <>
              <form
                className="model-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const typed = query.trim();
                  if (!typed) return;
                  const exact = groups.flatMap((g) => g.models.map((m) => ({ m, pid: g.prov.id }))).find((x) => x.m === typed);
                  pick(typed, exact ? exact.pid : targetProvider);
                }}
              >
                <div className="model-search">
                  <IconSearch size={13} />
                  <input
                    autoFocus={!coarsePointer()}
                    type="text"
                    value={query}
                    placeholder={t("Cari atau ketik model ID…")}
                    onChange={(e) => setQuery(e.target.value)}
                  />
                </div>
                {query.trim() && <button type="submit">{t("Pakai")}</button>}
              </form>
              {query.trim() && usable.length > 1 && (
                <label className="model-target">
                  <span>{t("Kirim ke")}</span>
                  <select value={targetProvider} onChange={(e) => setTargetProvider(e.target.value)}>
                    {usable.map((x) => (
                      <option key={x.id} value={x.id}>
                        {x.name}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <div className="model-list">
                {groups.map(({ prov, models }) => (
                  <div key={prov.id} className="model-group">
                    <div className="menu-label model-group-label">
                      <span className={`status-dot ${prov.status}`} />
                      {prov.name}
                    </div>
                    {models.length === 0 ? (
                      <div className="model-none">{t("Belum ada model — ketik ID di atas atau atur di Settings.")}</div>
                    ) : (
                      models.map((m) => {
                        const selected = m === model && sameProvider(prov.id, providerId);
                        const noTool = !modelSupportsTools(m, prov.noTools);
                        return (
                          <button
                            key={`${prov.id}:${m}`}
                            type="button"
                            className={`menu-item ${selected ? "selected" : ""}`}
                            onClick={() => pick(m, prov.id)}
                            title={
                              noTool
                                ? t("Model ini kemungkinan tidak bisa memakai alat (baca/edit file, perintah). Cocok untuk tanya jawab.")
                                : undefined
                            }
                          >
                            <span className="mono-sm">{m}</span>
                            {noTool && <span className="model-thinking-badge">{t("Tanpa alat")}</span>}
                            {selected && <IconCheck size={14} />}
                          </button>
                        );
                      })
                    )}
                  </div>
                ))}
                {q && groups.every((g) => g.models.length === 0) && (
                  <div className="model-none">{t("Tidak ada yang cocok. Tekan Enter untuk memakai “{q}”.", { q: query.trim() })}</div>
                )}
              </div>
            </>
          )}
          {thinking && usable.length > 0 && (
            <>
              <div className="menu-sep" />
              <div className="model-thinking">
                <div className="menu-label">{t("Tingkat berpikir")}</div>
                <div className="seg model-thinking-seg" role="radiogroup" aria-label={t("Tingkat berpikir")}>
                  {thinking.levels.map((l) => (
                    <button
                      key={l}
                      type="button"
                      role="radio"
                      aria-checked={thinking.level === l}
                      className={`seg-btn ${thinking.level === l ? "active" : ""}`}
                      onClick={() => thinking.set(l)}
                    >
                      {t(THINKING_LABEL[l])}
                    </button>
                  ))}
                </div>
                <div className="model-thinking-hint">
                  {t("Makin tinggi, jawaban makin teliti tapi lebih lama dan lebih banyak token. Diingat untuk model ini.")}
                </div>
              </div>
            </>
          )}
          <div className="menu-sep" />
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              setOpen(false);
              p.onManageProviders();
            }}
          >
            <span className="menu-item-icon">
              <IconSettings size={14} /> {t("Kelola provider…")}
            </span>
          </button>
        </div>
      )}
    </div>
  );
}
