import { useEffect, useRef, useState } from "react";

const EXAMPLE_MODELS = [
  "deepseek/deepseek-chat",
  "deepseek/deepseek-r1",
  "anthropic/claude-3.5-sonnet",
  "openai/gpt-4o-mini",
  "google/gemini-2.0-flash-001",
];

interface Props {
  model: string;
  setModel: (v: string) => void;
  recentModels: string[];
}

export default function ModelSelector({ model, setModel, recentModels }: Props) {
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState(model);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setCustomInput(model);
  }, [model]);

  useEffect(() => {
    if (!open) return;
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open]);

  const suggestions = Array.from(new Set([...recentModels, ...EXAMPLE_MODELS]));

  const shortName = model
    ? model.includes("/")
      ? model.split("/").pop()!
      : model
    : "Pilih model";

  return (
    <div className="model-selector-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`model-trigger ${!model ? "unset" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title={model || "Belum ada model dipilih — klik untuk atur model"}
      >
        <span className="model-trigger-label">{shortName}</span>
        <span className="model-caret">▾</span>
      </button>

      {open && (
        <div className="model-popover">
          <div className="model-popover-label">Custom Model ID (OpenAI-compatible)</div>
          <form
            className="model-custom-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (customInput.trim()) {
                setModel(customInput.trim());
                setOpen(false);
              }
            }}
          >
            <input
              autoFocus
              type="text"
              value={customInput}
              placeholder="cth: deepseek/deepseek-chat"
              onChange={(e) => setCustomInput(e.target.value)}
            />
            <button type="submit">Pakai</button>
          </form>

          <div className="model-popover-label">Contoh / Terakhir dipakai</div>
          <div className="model-list">
            {suggestions.map((m) => (
              <button
                key={m}
                type="button"
                className={`model-option ${m === model ? "selected" : ""}`}
                onClick={() => {
                  setModel(m);
                  setOpen(false);
                }}
              >
                <span>{m}</span>
                {m === model && <span>✓</span>}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
