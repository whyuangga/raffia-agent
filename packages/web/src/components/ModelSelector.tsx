import { useEffect, useRef, useState } from "react";
import { shortModelName } from "../format";
import { IconCheck, IconChevronDown } from "./icons";

// Examples only — Rune never selects a model by default.
const EXAMPLE_MODELS = [
  "deepseek/deepseek-chat",
  "anthropic/claude-sonnet-4",
  "openai/gpt-4o-mini",
  "google/gemini-2.5-flash",
  "qwen/qwen-2.5-coder-32b-instruct",
];

interface Props {
  model: string;
  setModel: (m: string) => void;
  recentModels: string[];
  placement?: "up" | "down";
}

export default function ModelSelector({ model, setModel, recentModels, placement = "up" }: Props) {
  const [open, setOpen] = useState(false);
  const [customInput, setCustomInput] = useState("");
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    setCustomInput(model);
    const onDocClick = (e: MouseEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("mousedown", onDocClick);
    return () => document.removeEventListener("mousedown", onDocClick);
  }, [open, model]);

  const suggestions = Array.from(new Set([...recentModels, ...EXAMPLE_MODELS]));

  return (
    <div className="model-wrap" ref={wrapRef}>
      <button
        type="button"
        className={`model-trigger ${model ? "" : "unset"}`}
        onClick={() => setOpen((o) => !o)}
        title={model || "Pilih model"}
      >
        <span className="model-trigger-label">{model ? shortModelName(model) : "Pilih model"}</span>
        <IconChevronDown size={13} />
      </button>

      {open && (
        <div className={`menu-pop model-pop ${placement}`}>
          <div className="menu-label">Model ID (OpenAI-compatible)</div>
          <form
            className="model-form"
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
          <div className="menu-sep" />
          <div className="menu-label">Terakhir dipakai &amp; contoh</div>
          <div className="model-list">
            {suggestions.map((m) => (
              <button
                key={m}
                type="button"
                className={`menu-item ${m === model ? "selected" : ""}`}
                onClick={() => {
                  setModel(m);
                  setOpen(false);
                }}
              >
                <span className="mono-sm">{m}</span>
                {m === model && <IconCheck size={14} />}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
