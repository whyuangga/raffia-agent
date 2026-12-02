import { useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatMessage, ToolActivity } from "@rune/shared";

interface Props {
  message: ChatMessage;
  streaming?: boolean;
  liveActivities?: ToolActivity[];
}

export default function Message({ message, streaming, liveActivities }: Props) {
  if (message.role === "user") {
    return (
      <div className="msg-row user">
        <div className="user-bubble">{message.content}</div>
      </div>
    );
  }

  if (message.role === "tool") {
    return null;
  }

  const activities =
    liveActivities && liveActivities.length > 0 ? liveActivities : message.activities ?? [];

  return (
    <div className="msg-row assistant">
      <div className="assistant-avatar-col">
        <div className="assistant-avatar">
          <img src="/assets/logo_rune_favicon_traced.svg" alt="Rune" className="assistant-logo" />
        </div>
        <span className="assistant-label">Rune</span>
      </div>

      <div className="assistant-body">
        {activities.length > 0 && <ActivityLine activities={activities} />}

        <div className="assistant-markdown">
          <ReactMarkdown
            remarkPlugins={[remarkGfm]}
            components={{
              code({ className, children, ...rest }) {
                const match = /language-([\w-]+)/.exec(className || "");
                const codeString = String(children).replace(/\n$/, "");
                const isBlock = Boolean(match) || codeString.includes("\n");

                if (!isBlock) {
                  return (
                    <code className="inline-code" {...rest}>
                      {children}
                    </code>
                  );
                }

                return <CodeBlock language={match?.[1] ?? "code"} value={codeString} />;
              },
              pre({ children }) {
                return <>{children}</>;
              },
              a({ href, children }) {
                return (
                  <a href={href} target="_blank" rel="noreferrer">
                    {children}
                  </a>
                );
              },
            }}
          >
            {message.content}
          </ReactMarkdown>
          {streaming && <span className="streaming-cursor" aria-hidden="true" />}
        </div>
      </div>
    </div>
  );
}

function CodeBlock({ language, value }: { language: string; value: string }) {
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      // clipboard unavailable
    }
  };

  return (
    <div className="code-block">
      <div className="code-block-header">
        <span className="code-lang">{language}</span>
        <button type="button" className="copy-code-btn" onClick={handleCopy}>
          {copied ? (
            <>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                <polyline points="20 6 9 17 4 12" />
              </svg>
              Copied
            </>
          ) : (
            <>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                <rect x="9" y="9" width="13" height="13" rx="2" ry="2" />
                <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
              </svg>
              Copy
            </>
          )}
        </button>
      </div>
      <pre className="code-pre">
        <code>{value}</code>
      </pre>
    </div>
  );
}

// Single muted line indicator (e.g. "ran shell · read_file"), expandable only on click
export function ActivityLine({ activities }: { activities: ToolActivity[] }) {
  const [open, setOpen] = useState(false);
  const running = activities.find((a) => a.status === "running");
  const label = running
    ? `running ${running.name}…`
    : `ran ${activities.map((a) => a.name).join(" · ")}`;

  return (
    <div className="activity-inline-wrap">
      <button
        type="button"
        className={`activity-inline-btn ${running ? "is-running" : ""}`}
        onClick={() => setOpen((o) => !o)}
        title="Klik untuk lihat ringkasan tool"
      >
        <span className="activity-dot" />
        <span className="activity-summary">{label}</span>
      </button>

      {open && (
        <div className="activity-details">
          {activities.map((a, idx) => (
            <div className="activity-detail-row" key={idx}>
              <div className="activity-detail-head">
                <strong>{a.name}</strong>
                <code>{JSON.stringify(a.args)}</code>
              </div>
              {a.output && <pre className="activity-detail-out">{a.output.slice(0, 600)}</pre>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
