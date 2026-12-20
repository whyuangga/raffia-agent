import { useCallback, useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { TermScreen, type TermSpan, type TermStyle, type TerminalInfo } from "@raffia/shared";
import { closeTerminal, createTerminal, listTerminals, resizeTerminal, restartTerminal, streamTerminal, terminalInput } from "../api";
import { keyToInput, terminalSnippet } from "../terminalKeys";
import { t } from "../i18n";
import { IconMessage, IconPlus, IconRefresh, IconX } from "./icons";
import "./workbench.css";

/** Lines rendered (older output stays in the terminal's memory and in "Kirim ke chat") */
const RENDER_LINES = 1500;

function xterm256(n: number): string {
  if (n < 232) {
    const k = n - 16;
    const v = (x: number) => (x ? 55 + x * 40 : 0);
    return `rgb(${v(Math.floor(k / 36))},${v(Math.floor(k / 6) % 6)},${v(k % 6)})`;
  }
  const l = 8 + (n - 232) * 10;
  return `rgb(${l},${l},${l})`;
}

function styleOf(st: TermStyle | null): { className?: string; style?: CSSProperties } {
  if (!st) return {};
  const cls: string[] = [];
  const css: CSSProperties = {};
  let fg = st.fg;
  let bg = st.bg;
  if (st.inverse) {
    [fg, bg] = [bg ?? "fg", fg ?? "bg"];
  }
  const color = (c: number | string | undefined, kind: "f" | "b") => {
    if (c === undefined) return;
    if (c === "fg" || c === "bg") cls.push(`t${kind}-${c}`);
    else if (typeof c === "number" && c < 16) cls.push(`t${kind}${c}`);
    else (kind === "f" ? (css.color = typeof c === "number" ? xterm256(c) : c) : (css.background = typeof c === "number" ? xterm256(c) : c));
  };
  color(fg, "f");
  color(bg, "b");
  if (st.bold) cls.push("tb");
  if (st.dim) cls.push("td");
  if (st.italic) cls.push("ti");
  if (st.underline) cls.push("tu");
  return { className: cls.join(" ") || undefined, style: Object.keys(css).length ? css : undefined };
}

function renderLine(spans: TermSpan[], cursorCol: number | null): ReactNode[] {
  const out: ReactNode[] = [];
  let col = 0;
  let placed = cursorCol === null;
  spans.forEach((sp, i) => {
    const s = styleOf(sp.style);
    if (!placed && cursorCol! < col + sp.text.length) {
      const at = cursorCol! - col;
      if (at > 0) out.push(<span key={`${i}a`} {...s}>{sp.text.slice(0, at)}</span>);
      out.push(<span key={`${i}c`} className="term-cursor">{sp.text[at]}</span>);
      if (at + 1 < sp.text.length) out.push(<span key={`${i}b`} {...s}>{sp.text.slice(at + 1)}</span>);
      placed = true;
    } else out.push(<span key={i} {...s}>{sp.text}</span>);
    col += sp.text.length;
  });
  if (!placed) {
    if (cursorCol! > col) out.push(<span key="pad">{" ".repeat(cursorCol! - col)}</span>);
    out.push(<span key="cur" className="term-cursor"> </span>);
  }
  return out;
}

export default function TerminalPane({ request, onToChat }: { request?: { id?: string; seq: number } | null; onToChat?: (text: string) => void }) {
  const [terms, setTerms] = useState<TerminalInfo[] | null>(null);
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const textOf = useRef<() => string>(() => "");
  const created = useRef(false);

  const reload = useCallback(async (select?: string) => {
    try {
      const r = await listTerminals();
      setTerms(r.terminals);
      setError(null);
      setActive((cur) => (select && r.terminals.some((x) => x.id === select) ? select : cur && r.terminals.some((x) => x.id === cur) ? cur : (r.terminals[r.terminals.length - 1]?.id ?? null)));
      return r.terminals;
    } catch (e) {
      setError((e as Error).message);
      return null;
    }
  }, []);

  const add = useCallback(async () => {
    try {
      const info = await createTerminal({ cols: 100, rows: 24 });
      await reload(info.id);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [reload]);

  useEffect(() => {
    void reload().then((list) => {
      // Opening the tab with no terminal yet: start one
      if (list && list.length === 0 && !created.current) {
        created.current = true;
        void add();
      }
    });
  }, [reload, add]);

  // The AI opened / used a terminal: show it
  useEffect(() => {
    if (request) void reload(request.id);
  }, [request, reload]);

  const close = async (id: string) => {
    await closeTerminal(id).catch(() => undefined);
    await reload();
  };

  const onInfo = useCallback((info: TerminalInfo) => {
    setTerms((list) => list?.map((x) => (x.id === info.id ? info : x)) ?? list);
  }, []);
  const onClosed = useCallback(() => void reload(), [reload]);

  const cur = terms?.find((x) => x.id === active) ?? null;

  return (
    <div className="rp-body term-pane">
      <div className="term-tabs" role="tablist">
        {terms?.map((x) => (
          <span key={x.id} className={`term-tab ${x.id === active ? "active" : ""}`}>
            <button type="button" role="tab" aria-selected={x.id === active} onClick={() => setActive(x.id)} title={x.cwd}>
              <i className={`term-dot ${x.running || x.restored ? "on" : ""}`} aria-hidden="true" />
              {x.title}
            </button>
            <button type="button" className="term-x" onClick={() => void close(x.id)} title={t("Tutup terminal")} aria-label={t("Tutup terminal")}>
              <IconX size={12} />
            </button>
          </span>
        ))}
        <button type="button" className="ghost-icon" onClick={() => void add()} title={t("Terminal baru")} aria-label={t("Terminal baru")}>
          <IconPlus size={15} />
        </button>
        <span className="term-tools">
          {cur && onToChat && (
            <button type="button" className="ghost-icon" onClick={() => onToChat(terminalSnippet(textOf.current()))} title={t("Kirim keluaran ke kotak chat")} aria-label={t("Kirim keluaran ke kotak chat")}>
              <IconMessage size={15} />
            </button>
          )}
          {cur && (
            <button type="button" className="ghost-icon" onClick={() => void restartTerminal(cur.id).then(onInfo).catch(() => undefined)} title={t("Mulai ulang shell")} aria-label={t("Mulai ulang shell")}>
              <IconRefresh size={15} />
            </button>
          )}
        </span>
      </div>
      {error && <div className="rp-note">{error}</div>}
      {cur ? <TermView key={cur.id} info={cur} onInfo={onInfo} onClosed={onClosed} textOf={textOf} /> : terms && !error && <div className="rp-note">{t("Belum ada terminal.")}</div>}
    </div>
  );
}

function TermView({
  info,
  onInfo,
  onClosed,
  textOf,
}: {
  info: TerminalInfo;
  onInfo: (i: TerminalInfo) => void;
  onClosed: () => void;
  textOf: React.MutableRefObject<() => string>;
}) {
  const id = info.id;
  const screen = useRef(new TermScreen(3000, 24));
  const [, setTick] = useState(0);
  const frame = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  const measureRef = useRef<HTMLSpanElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const stick = useRef(true);
  const composing = useRef(false);
  const [focused, setFocused] = useState(false);
  const [line, setLine] = useState("");
  const history = useRef<{ items: string[]; at: number }>({ items: [], at: 0 });
  const size = useRef({ cols: 0, rows: 0 });

  textOf.current = () => screen.current.text();

  const redraw = useCallback(() => {
    if (frame.current) return;
    frame.current = requestAnimationFrame(() => {
      frame.current = 0;
      setTick((n) => n + 1);
    });
  }, []);

  // Typing: keys are batched for a moment and sent in order
  const pending = useRef("");
  const chain = useRef<Promise<unknown>>(Promise.resolve());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const send = useCallback(
    (data: string) => {
      pending.current += data;
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        const chunk = pending.current;
        pending.current = "";
        chain.current = chain.current.then(() => terminalInput(id, chunk)).catch(() => undefined);
      }, 8);
    },
    [id]
  );

  // Live output (reconnects when the connection drops)
  useEffect(() => {
    const ac = new AbortController();
    let done = false;
    void (async () => {
      while (!done) {
        try {
          for await (const ev of streamTerminal(id, ac.signal)) {
            if (ev.type === "snapshot") {
              screen.current = new TermScreen(3000, size.current.rows || 24);
              screen.current.write(ev.data);
              onInfo(ev.info);
            } else if (ev.type === "output") screen.current.write(ev.data);
            else if (ev.type === "info") onInfo(ev.info);
            else if (ev.type === "closed") {
              done = true;
              onClosed();
            }
            redraw();
          }
        } catch (e) {
          if (ac.signal.aborted) return;
          // Closed elsewhere (another device, or the AI): stop retrying
          if ((e as { code?: unknown }).code === "terminal_missing") {
            done = true;
            onClosed();
            return;
          }
        }
        if (!done) await new Promise((r) => setTimeout(r, 1500));
      }
    })();
    return () => {
      done = true;
      ac.abort();
      cancelAnimationFrame(frame.current);
      frame.current = 0;
    };
  }, [id, onInfo, onClosed, redraw]);

  // Terminal size follows the panel
  useEffect(() => {
    const body = bodyRef.current;
    const m = measureRef.current;
    if (!body || !m || typeof ResizeObserver === "undefined") return;
    let tm: ReturnType<typeof setTimeout> | null = null;
    const fit = () => {
      const cw = m.getBoundingClientRect().width / 10 || 7.2;
      const lh = m.getBoundingClientRect().height || 17;
      const cols = Math.max(20, Math.floor((body.clientWidth - 16) / cw));
      const rows = Math.max(5, Math.floor((body.clientHeight - 8) / lh));
      if (cols === size.current.cols && rows === size.current.rows) return;
      size.current = { cols, rows };
      screen.current.rows = rows;
      void resizeTerminal(id, cols, rows).catch(() => undefined);
    };
    const ro = new ResizeObserver(() => {
      if (tm) clearTimeout(tm);
      tm = setTimeout(fit, 120);
    });
    ro.observe(body);
    fit();
    return () => {
      ro.disconnect();
      if (tm) clearTimeout(tm);
    };
  }, [id]);

  useLayoutEffect(() => {
    const body = bodyRef.current;
    if (body && stick.current) body.scrollTop = body.scrollHeight;
  });

  const onScroll = () => {
    const b = bodyRef.current;
    if (b) stick.current = b.scrollHeight - b.scrollTop - b.clientHeight < 40;
  };

  const focusInput = () => {
    if (window.getSelection()?.toString()) return; // selecting text to copy
    inputRef.current?.focus({ preventScroll: true });
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!info.pty || e.nativeEvent.isComposing) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "c" && window.getSelection()?.toString()) return;
    const seq = keyToInput(e);
    if (seq !== null) {
      e.preventDefault();
      stick.current = true;
      send(seq);
    } else if (e.target !== inputRef.current && e.key.length === 1 && !e.ctrlKey && !e.metaKey) {
      e.preventDefault();
      send(e.key);
      inputRef.current?.focus({ preventScroll: true });
    }
  };

  // Phones type into the hidden box: a space stays in it so Backspace on an "empty" box still reaches us
  const resetBox = (el: HTMLTextAreaElement) => {
    el.value = " ";
    el.setSelectionRange(1, 1);
  };
  const takeBox = (el: HTMLTextAreaElement, inputType?: string) => {
    if (composing.current) return;
    if (inputType === "deleteContentBackward" && el.value.length < 1) send("\x7f");
    else {
      const v = el.value.startsWith(" ") ? el.value.slice(1) : el.value;
      if (v) send(v.replace(/\r?\n/g, "\r"));
    }
    stick.current = true;
    resetBox(el);
  };

  const sc = screen.current;
  const rows = sc.spans(RENDER_LINES);
  const from = sc.lineCount - rows.length;
  const cursor = sc.cursor;
  const showCursor = info.pty && info.running && focused;

  const submitLine = () => {
    const v = line;
    if (v.trim()) history.current = { items: [...history.current.items, v].slice(-100), at: history.current.items.length + 1 };
    send(`${v}\r`);
    setLine("");
    stick.current = true;
  };

  return (
    <div className="term-wrap" onKeyDown={onKeyDown}>
      {!info.pty && (
        <div className="term-note">{t("Mode sederhana: program layar penuh dan input tersembunyi (kata sandi) belum didukung di terminal ini.")}</div>
      )}
      {/* Outside the scrolling output: focusing it must not scroll */}
      {info.pty && (
        <textarea
          ref={inputRef}
          className="term-input"
          defaultValue=" "
          autoCapitalize="off"
          autoComplete="off"
          autoCorrect="off"
          spellCheck={false}
          aria-label={t("Ketik di terminal")}
          onFocus={(e) => {
            setFocused(true);
            resetBox(e.currentTarget);
          }}
          onBlur={() => setFocused(false)}
          onInput={(e) => takeBox(e.currentTarget, (e.nativeEvent as InputEvent).inputType)}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={(e) => {
            composing.current = false;
            takeBox(e.currentTarget);
          }}
          onPaste={(e) => {
            e.preventDefault();
            const text = e.clipboardData.getData("text");
            if (text) send(text.replace(/\r?\n/g, "\r"));
          }}
        />
      )}
      <div ref={bodyRef} className="term-body" onScroll={onScroll} onMouseUp={info.pty ? focusInput : undefined} tabIndex={-1} role="log" aria-label={info.title}>
        <span ref={measureRef} className="term-measure" aria-hidden="true">
          MMMMMMMMMM
        </span>
        {rows.map((spans, i) => (
          <div className="term-line" key={from + i}>
            {renderLine(spans, showCursor && from + i === cursor.row ? cursor.col : null)}
          </div>
        ))}
      </div>
      {!info.running && !info.restored && (
        <div className="term-stopped">
          <span>{info.exitCode === undefined || info.exitCode === null ? t("Shell berhenti.") : t("Shell berhenti (exit {code}).", { code: info.exitCode })}</span>
          <button type="button" className="btn-secondary" onClick={() => void restartTerminal(id).then(onInfo).catch(() => undefined)}>
            {t("Mulai lagi")}
          </button>
        </div>
      )}
      {info.pty ? (
        <div className="term-keys">
          {(
            [
              ["Esc", "\x1b"],
              ["Tab", "\t"],
              ["Ctrl+C", "\x03"],
              ["↑", "\x1b[A"],
              ["↓", "\x1b[B"],
              ["←", "\x1b[D"],
              ["→", "\x1b[C"],
            ] as const
          ).map(([label, seq]) => (
            <button key={label} type="button" onClick={() => send(seq)} onMouseDown={(e) => e.preventDefault()}>
              {label}
            </button>
          ))}
        </div>
      ) : (
        <div className="term-line-input">
          <input
            type="text"
            value={line}
            placeholder={t("Ketik perintah lalu Enter")}
            aria-label={t("Ketik di terminal")}
            autoCapitalize="off"
            autoComplete="off"
            spellCheck={false}
            onChange={(e) => setLine(e.target.value)}
            onKeyDown={(e) => {
              const h = history.current;
              if (e.key === "Enter") {
                e.preventDefault();
                submitLine();
              } else if (e.key === "ArrowUp" && h.items.length) {
                e.preventDefault();
                h.at = Math.max(0, h.at - 1);
                setLine(h.items[h.at] ?? "");
              } else if (e.key === "ArrowDown" && h.items.length) {
                e.preventDefault();
                h.at = Math.min(h.items.length, h.at + 1);
                setLine(h.items[h.at] ?? "");
              } else if (e.ctrlKey && e.key.toLowerCase() === "c" && !(e.currentTarget.selectionEnd! > e.currentTarget.selectionStart!)) {
                e.preventDefault();
                send("\x03");
              }
            }}
          />
          <button type="button" className="btn-secondary" onClick={() => send("\x03")} title={t("Hentikan perintah yang berjalan")}>
            Ctrl+C
          </button>
        </div>
      )}
    </div>
  );
}
