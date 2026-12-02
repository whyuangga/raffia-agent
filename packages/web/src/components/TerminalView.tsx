import { useEffect, useRef } from "react";
import type { ToolActivity } from "@rune/shared";
import { formatDuration } from "../format";

interface Props {
  shells: ToolActivity[];
  workspaceName: string;
  streaming: boolean;
}

// Read-only terminal transcript of every shell command Rune ran in this session.
export default function TerminalView({ shells, workspaceName, streaming }: Props) {
  const endRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    endRef.current?.scrollIntoView({ block: "end" });
  }, [shells.length, streaming]);

  return (
    <div className="terminal-wrap">
      <div className="terminal">
        <div className="terminal-head">
          <span className="terminal-dots">
            <i />
            <i />
            <i />
          </span>
          <span className="terminal-title">{workspaceName} — shell</span>
        </div>
        <div className="terminal-body">
          {shells.length === 0 ? (
            <div className="terminal-empty">
              Belum ada perintah shell di sesi ini. Rune menjalankan perintah di shell kamu sendiri, dibatasi
              mode akses (<strong>Read-only</strong>, <strong>Workspace</strong>, atau <strong>Full access</strong>).
            </div>
          ) : (
            shells.map((s, idx) => (
              <div className="term-entry" key={idx}>
                <div className="term-cmd">
                  <span className="term-prompt">{workspaceName} $</span>
                  <span>{String(s.args?.command ?? "")}</span>
                  {s.durationMs !== undefined && (
                    <span className="term-time">{formatDuration(s.durationMs)}</span>
                  )}
                </div>
                {s.status === "running" ? (
                  <div className="term-out muted">
                    <span className="spinner" /> running…
                  </div>
                ) : (
                  s.output && <pre className="term-out">{s.output}</pre>
                )}
              </div>
            ))
          )}
          <div ref={endRef} />
        </div>
      </div>
    </div>
  );
}
