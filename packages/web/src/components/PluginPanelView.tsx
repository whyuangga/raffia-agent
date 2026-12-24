import { useCallback, useEffect, useRef, useState } from "react";
import type { PluginPanelInfo } from "@raffia/shared";
import { dispatchPluginPanelAction, renderPluginPanel } from "../api";
import { t } from "../i18n";
import { IconRefresh } from "./icons";

interface Props {
  panel: PluginPanelInfo;
  conversationId?: string;
}

export default function PluginPanelView({ panel, conversationId }: Props) {
  const [html, setHtml] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const iframeRef = useRef<HTMLIFrameElement>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await renderPluginPanel(panel.id, conversationId);
      setHtml(res.html);
    } catch (e) {
      setError((e as Error).message);
    }
    setLoading(false);
  }, [panel.id, conversationId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    const onMsg = (ev: MessageEvent) => {
      if (ev.source !== iframeRef.current?.contentWindow) return;
      const d = ev.data as { __raffiaPanel?: boolean; reqId?: string; action?: string; payload?: Record<string, unknown> } | null;
      if (!d || !d.__raffiaPanel || !d.reqId) return;
      void dispatchPluginPanelAction(panel.id, String(d.action ?? ""), d.payload ?? {}, conversationId)
        .then((r) => {
          iframeRef.current?.contentWindow?.postMessage({ __raffiaPanelReply: true, reqId: d.reqId, result: r.result }, "*");
        })
        .catch((err: Error) => {
          iframeRef.current?.contentWindow?.postMessage({ __raffiaPanelReply: true, reqId: d.reqId, error: err.message }, "*");
        });
    };
    window.addEventListener("message", onMsg);
    return () => window.removeEventListener("message", onMsg);
  }, [panel.id, conversationId]);

  return (
    <div style={{ display: "flex", flexDirection: "column", height: "100%", minHeight: 0 }}>
      <div className="rp-toolbar" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "8px 12px", borderBottom: "1px solid var(--border)" }}>
        <div style={{ minWidth: 0 }}>
          <div style={{ fontWeight: 600, fontSize: 13 }}>{panel.title}</div>
          <div className="faint-text" style={{ fontSize: 11.5 }}>
            {panel.description || panel.pluginName}
          </div>
        </div>
        <button type="button" className="ghost-icon" onClick={() => void load()} title={t("Muat ulang panel")}>
          <IconRefresh size={14} />
        </button>
      </div>
      {loading ? (
        <div className="pane-empty" style={{ padding: 20 }}>
          <span className="spinner" /> {t("Memuat panel…")}
        </div>
      ) : error ? (
        <div className="pane-notice err" style={{ margin: 12 }}>
          {error}
        </div>
      ) : (
        <iframe
          ref={iframeRef}
          title={panel.title}
          sandbox="allow-scripts allow-forms"
          srcDoc={html}
          style={{ flex: 1, width: "100%", border: "none", background: "transparent" }}
        />
      )}
    </div>
  );
}
