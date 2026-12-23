import { useEffect, useRef, useState } from "react";
import { modelSupportsTools, type ProviderInfo } from "@raffia/shared";
import { useBackLayer } from "../back";
import { t } from "../i18n";
import { IconCheck, IconSearch } from "./icons";
import "./retry-menu.css";

interface Props {
  providers: ProviderInfo[];
  currentModel?: string;
  currentProviderId?: string;
  onSelect: (model: string, providerId: string) => void;
  onClose: () => void;
}

/**
 * Lazy model picker for #30 ("Ulangi jawaban dengan model lain").
 * Sends a one-shot retry for a single turn without changing the chat's active model.
 */
export default function RetryMenu({ providers, currentModel, currentProviderId, onSelect, onClose }: Props) {
  const [filter, setFilter] = useState("");
  const [custom, setCustom] = useState("");
  const ref = useRef<HTMLDivElement>(null);

  useBackLayer(true, onClose);
  useEffect(() => {
    const onDoc = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) onClose();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    document.addEventListener("mousedown", onDoc);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onDoc);
      document.removeEventListener("keydown", onKey);
    };
  }, [onClose]);

  const enabled = providers.filter((p) => p.enabled);
  const q = filter.trim().toLowerCase();
  const totalModels = enabled.reduce((n, p) => n + p.models.length, 0);
  const currentListed = Boolean(currentModel && enabled.some((p) => p.models.includes(currentModel)));

  return (
    <div ref={ref} className="popover-menu retry-pop" role="dialog" aria-label={t("Ulangi dengan model lain")}>
      <div className="menu-section-label">{t("Ulangi jawaban ini dengan model:")}</div>
      {totalModels > 6 && (
        <div className="model-search">
          <IconSearch size={13} />
          <input
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            placeholder={t("Cari model…")}
            autoFocus
          />
        </div>
      )}
      <div className="retry-list">
        {currentModel && !currentListed && (!q || currentModel.toLowerCase().includes(q)) && (
          <button
            type="button"
            className="menu-item"
            onClick={() => {
              onSelect(currentModel, currentProviderId ?? "");
              onClose();
            }}
          >
            <span className="mono-sm">{currentModel}</span>
            <span className="model-thinking-badge">{t("Sama")}</span>
          </button>
        )}
        {enabled.map((prov) => {
          const list = q
            ? prov.models.filter((m) => m.toLowerCase().includes(q) || prov.name.toLowerCase().includes(q))
            : prov.models;
          if (!list.length) return null;
          const pid = prov.id === "env" ? "" : prov.id;
          return (
            <div key={prov.id} className="menu-group">
              <div className="menu-group-head">
                <span>{prov.name}</span>
              </div>
              {list.map((m) => {
                const same = m === currentModel && pid === (currentProviderId ?? "");
                const noTool = !modelSupportsTools(m, prov.noTools);
                return (
                  <button
                    key={`${prov.id}:${m}`}
                    type="button"
                    className={`menu-item ${same ? "selected" : ""}`}
                    onClick={() => {
                      onSelect(m, pid);
                      onClose();
                    }}
                  >
                    <span className="mono-sm">{m}</span>
                    {noTool && <span className="model-thinking-badge">{t("Tanpa alat")}</span>}
                    {same && <IconCheck size={13} />}
                  </button>
                );
              })}
            </div>
          );
        })}
      </div>
      <form
        className="retry-form"
        onSubmit={(e) => {
          e.preventDefault();
          const m = custom.trim();
          if (!m) return;
          onSelect(m, currentProviderId ?? "");
          onClose();
        }}
      >
        <input
          value={custom}
          onChange={(e) => setCustom(e.target.value)}
          placeholder={t("Atau ketik model ID…")}
        />
        <button type="submit" className="pill-btn" disabled={!custom.trim()}>
          {t("Pakai")}
        </button>
      </form>
    </div>
  );
}
