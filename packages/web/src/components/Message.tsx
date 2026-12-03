import { memo, useState } from "react";
import ReactMarkdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { ChatMessage, ToolActivity } from "@rune/shared";
import { formatDuration, toolLabel } from "../format";
import {
  IconCheck,
  IconCheckCircle,
  IconChevronRight,
  IconCopy,
  IconFork,
  IconWrench,
} from "./icons";
import { t, useLang } from "../i18n";

interface Props {
  message: ChatMessage;
  streaming?: boolean;
  liveActivities?: ToolActivity[];
  onFork?: () => void;
}

function Message({ message, streaming, liveActivities, onFork }: Props) {
  useLang(); // memo: re-render when the UI language changes
  if (message.role === "user") {
    return (
      <div className="msg msg-user">
        <div className="user-bubble">{message.content}</div>
      </div>
    );
  }
  if (message.role === "tool") return null;

  const activities =
    liveActivities && liveActivities.length > 0 ? liveActivities : message.activities ?? [];
  const hasText = message.content.trim().length > 0;

  return (
    <div className="msg msg-assistant">
      {activities.length > 0 && <ToolSteps activities={activities} />}

      {hasText && (
        <div className="md">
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
                return <CodeBlock language={match?.[1] ?? ""} value={codeString} />;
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
        </div>
      )}

      {hasText && !streaming && (
        <div className="msg-actions">
          <CopyButton value={message.content} />
          {onFork && (
            <button type="button" className="ghost-icon sm" onClick={onFork} title={t("Fork sesi dari sini")}>
              <IconFork size={15} />
            </button>
          )}
        </div>
      )}
    </div>
  );
}

export default memo(Message);

function CopyButton({ value }: { value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="ghost-icon sm"
      title={copied ? t("Tersalin") : t("Salin")}
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(value);
          setCopied(true);
          setTimeout(() => setCopied(false), 1400);
        } catch {
          // clipboard unavailable
        }
      }}
    >
      {copied ? <IconCheck size={15} /> : <IconCopy size={15} />}
    </button>
  );
}

function CodeBlock({ language, value }: { language: string; value: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="code-block">
      <div className="code-head">
        <span>{language || "code"}</span>
        <button
          type="button"
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(value);
              setCopied(true);
              setTimeout(() => setCopied(false), 1400);
            } catch {
              // ignore
            }
          }}
        >
          {copied ? <IconCheck size={13} /> : <IconCopy size={13} />}
          {copied ? "Copied" : "Copy"}
        </button>
      </div>
      <pre>
        <code>{value}</code>
      </pre>
    </div>
  );
}

const VISIBLE_STEPS = 3;

export function ToolSteps({ activities }: { activities: ToolActivity[] }) {
  const [expandedAll, setExpandedAll] = useState(false);

  if (activities.length === 1) {
    return (
      <div className="steps">
        <StepRow activity={activities[0]} single />
      </div>
    );
  }

  const hidden = activities.length - VISIBLE_STEPS;
  const visible = expandedAll || hidden <= 0 ? activities : activities.slice(-VISIBLE_STEPS);

  return (
    <div className="steps">
      <button type="button" className="steps-toggle" onClick={() => setExpandedAll((v) => !v)}>
        <IconChevronRight size={12} className={`caret ${expandedAll ? "down" : ""}`} />
        <span>{expandedAll ? "Hide steps" : `See ${activities.length} steps`}</span>
      </button>
      <div className="steps-list">
        {visible.map((a, idx) => (
          <StepRow key={idx} activity={a} />
        ))}
      </div>
    </div>
  );
}

function StepRow({ activity, single }: { activity: ToolActivity; single?: boolean }) {
  const [open, setOpen] = useState(false);
  const running = activity.status === "running";
  return (
    <div className={`step ${single ? "single" : ""}`}>
      <button type="button" className="step-head" onClick={() => setOpen((o) => !o)}>
        <span className="step-icon">
          {running ? (
            <span className="spinner" />
          ) : single ? (
            <IconCheckCircle size={14} />
          ) : (
            <IconWrench size={13} />
          )}
        </span>
        <span className="step-label">{toolLabel(activity)}</span>
        {!single && activity.durationMs !== undefined && (
          <span className="step-time">{formatDuration(activity.durationMs)}</span>
        )}
        <IconChevronRight size={13} className={`step-caret ${open ? "down" : ""}`} />
      </button>
      {open && (
        <div className="step-detail">
          <code className="step-args">{JSON.stringify(activity.args)}</code>
          {activity.output ? (
            <pre className="step-out">{activity.output.slice(0, 4000)}</pre>
          ) : (
            <div className="step-out muted">{running ? t("Berjalan…") : t("(tanpa output)")}</div>
          )}
        </div>
      )}
    </div>
  );
}

export function WorkingIndicator({ label = "Working…" }: { label?: string }) {
  return (
    <div className="working">
      <span aria-hidden="true" className="rune-logo working-logo" />
      <span className="working-text">{label}</span>
    </div>
  );
}
