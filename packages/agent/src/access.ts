import os from "node:os";
import path from "node:path";
import { ACCESS_MODES, DEFAULT_ACCESS_MODE, type AccessMode, type ShellDialect } from "@raffia/shared";

/**
 * Workspace access modes, DSH vocabulary, enforced by Raffia's own command policy (no OS sandbox).
 *
 * The analyzer reads a POSIX-ish shell command and decides whether it fits the mode:
 * - read-only: every command must be a known read-only program (ls, cat, grep, git status, …) and nothing
 *   may be redirected into a file.
 * - workspace-write: anything may run, but file-changing commands, redirects and `cd` targets must stay
 *   inside the workspace; sudo, global installs and system services always need approval.
 * - danger-full-access: no path policy.
 * A command outside the policy is not silently blocked — the shell tool asks the user for a one-time
 * approval (like DSH's sandbox escalation).
 *
 * This is a policy, not a sandbox: a script (python x.py, npm run …) can still do anything the user can.
 */

export const MODE_LABEL: Record<AccessMode, string> = {
  "read-only": "Read-only",
  "workspace-write": "Workspace",
  "danger-full-access": "Full access",
};

export function normalizeAccessMode(v: unknown, legacyTrusted?: unknown): AccessMode {
  if (typeof v === "string" && (ACCESS_MODES as string[]).includes(v)) return v as AccessMode;
  if (legacyTrusted === true) return "workspace-write";
  if (legacyTrusted === false) return "read-only";
  return DEFAULT_ACCESS_MODE;
}

/** Effective access mode of a tool call context. */
export function contextMode(ctx: { mode?: AccessMode; trusted?: boolean }): AccessMode {
  return normalizeAccessMode(ctx.mode, ctx.trusted);
}

/** One-line description for the model (system prompt). */
export function modePrompt(mode: AccessMode, workspaceDir: string): string {
  const ws = workspaceDir;
  const edits =
    " To create or change text files use edit_file (exact search → replace; several edits per call) or write_file (new file / full rewrite), " +
    "plus move_file and delete_file — not shell redirects, sed or Set-Content; the user sees each change as a diff. Read a file before editing it.";
  if (mode === "read-only") {
    return (
      `Workspace access mode: READ-ONLY (${ws}). read_file/search_files work; shell is for read-only commands ` +
      "(ls, cat, grep, find, git status/log/diff, …). Commands and edit tools that change files need the user's approval — " +
      "prefer reading, and suggest the user switch to Workspace mode when changes are needed." +
      edits
    );
  }
  if (mode === "workspace-write") {
    return (
      `Workspace access mode: WORKSPACE (${ws}). Shell and the edit tools may create/modify files only inside this folder. ` +
      "Writing outside it, sudo, global installs (npm -g, pip install, brew/apt) need the user's approval." +
      edits
    );
  }
  return `Workspace access mode: FULL ACCESS (${ws}). Shell and the edit tools run without path restrictions; destructive commands are still blocked.${edits}`;
}

// ---------------------------------------------------------------- lexer

interface Redirect {
  op: string;
  target: string;
}

interface Segment {
  argv: string[];
  redirects: Redirect[];
  /** PowerShell: the segment starts with an expression ($var, [Type]::Method, "string", 42) */
  expr?: boolean;
}

interface Parsed {
  segments: Segment[];
  /** Bodies of $(…) and `…` — analyzed as commands of their own */
  subs: string[];
}

class ParseError extends Error {}

const OPS = ["&&", "||", ";;", "|&", ";", "|", "&", "\n"];

/** Split a command line into simple commands with their redirects. Quotes are removed. */
export function parseCommand(input: string, dialect: ShellDialect = "posix"): Parsed {
  if (dialect === "powershell") return parsePowerShell(input);
  if (dialect === "cmd") return parseCmd(input);
  return parsePosix(input);
}

function parsePosix(input: string): Parsed {
  const segments: Segment[] = [];
  const subs: string[] = [];
  let argv: string[] = [];
  let redirects: Redirect[] = [];
  let word = null as string | null;
  let pendingRedirect: string | null = null;
  let i = 0;

  const endWord = () => {
    if (word === null) return;
    if (pendingRedirect !== null) {
      redirects.push({ op: pendingRedirect, target: word });
      pendingRedirect = null;
    } else {
      argv.push(word);
    }
    word = null;
  };
  const endSegment = () => {
    endWord();
    if (pendingRedirect !== null) throw new ParseError(`redirect ${pendingRedirect} tanpa target`);
    if (argv.length || redirects.length) segments.push({ argv, redirects });
    argv = [];
    redirects = [];
  };
  /** Read a balanced $( … ) starting after "$(" */
  const readParen = (): string => {
    let depth = 1;
    let out = "";
    while (i < input.length) {
      const ch = input[i];
      if (ch === "\\") {
        out += ch + (input[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (ch === "'") {
        const end = input.indexOf("'", i + 1);
        if (end < 0) throw new ParseError("kutip ' tidak ditutup");
        out += input.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      if (ch === "(") depth++;
      if (ch === ")") {
        depth--;
        if (depth === 0) {
          i++;
          return out;
        }
      }
      out += ch;
      i++;
    }
    throw new ParseError("$( tidak ditutup");
  };

  while (i < input.length) {
    const ch = input[i];

    // comments
    if (ch === "#" && word === null) {
      while (i < input.length && input[i] !== "\n") i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      endWord();
      i++;
      continue;
    }
    if (ch === "\\" && input[i + 1] === "\n") {
      i += 2;
      continue;
    }

    // redirections: [n]> >> >| &> &>> [n]< <<< (heredoc << is input)
    const redir = input.slice(i).match(/^(&>>|&>|>>|>\||>&|>|<<<|<<-?|<&|<>|<)/);
    if (redir) {
      let fdPrefix = "";
      if (word !== null && /^\d+$/.test(word)) {
        fdPrefix = word;
        word = null;
      } else {
        endWord();
      }
      const op = redir[1];
      const opText = fdPrefix + op;
      i += op.length;
      if (op.startsWith("<<") && op !== "<<<") {
        // heredoc: skip delimiter word; body lines are stdin, not commands
        const m = input.slice(i).match(/^\s*(['"]?)([A-Za-z0-9_\-]+)\1/);
        if (m) {
          i += m[0].length;
          const delim = m[2];
          const nl = input.indexOf("\n", i);
          if (nl >= 0) {
            const rest = input.slice(nl + 1);
            const endRe = new RegExp(`^\\t*${delim}\\s*$`, "m");
            const em = endRe.exec(rest);
            const remaining = em ? rest.slice(em.index + em[0].length) : "";
            // keep the remainder of the heredoc line as part of this command
            input = input.slice(0, nl) + "\n" + remaining;
          }
        }
        continue;
      }
      if (op === ">&" || op === "<&") {
        // 2>&1, >&2: fd duplication, or >&file (bash) when the target is not a number
        const m = input.slice(i).match(/^\s*([0-9]+-?|-)/);
        if (m) {
          i += m[0].length;
          continue;
        }
      }
      pendingRedirect = opText;
      continue;
    }

    const op = OPS.find((o) => input.startsWith(o, i));
    if (op) {
      endSegment();
      i += op.length;
      continue;
    }
    // subshell / group parentheses: treat as separators
    if ((ch === "(" || ch === ")") && word === null) {
      endSegment();
      i++;
      continue;
    }
    if ((ch === "{" || ch === "}") && word === null && /[\s;]|$/.test(input[i + 1] ?? "")) {
      endSegment();
      i++;
      continue;
    }

    // words
    if (word === null) word = "";
    if (ch === "'") {
      const end = input.indexOf("'", i + 1);
      if (end < 0) throw new ParseError("kutip ' tidak ditutup");
      word += input.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    if (ch === '"') {
      i++;
      let closed = false;
      while (i < input.length) {
        const c = input[i];
        if (c === "\\" && i + 1 < input.length) {
          word += input[i + 1];
          i += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          i++;
          break;
        }
        if (c === "$" && input[i + 1] === "(") {
          i += 2;
          subs.push(readParen());
          word += "$SUB";
          continue;
        }
        if (c === "`") {
          const end = input.indexOf("`", i + 1);
          if (end < 0) throw new ParseError("backtick tidak ditutup");
          subs.push(input.slice(i + 1, end));
          word += "$SUB";
          i = end + 1;
          continue;
        }
        word += c;
        i++;
      }
      if (!closed) throw new ParseError('kutip " tidak ditutup');
      continue;
    }
    if (ch === "\\") {
      word += input[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === "$" && input[i + 1] === "(") {
      if (input[i + 2] === "(") {
        // arithmetic $(( … ))
        const end = input.indexOf("))", i);
        if (end < 0) throw new ParseError("$(( tidak ditutup");
        word += "0";
        i = end + 2;
        continue;
      }
      i += 2;
      subs.push(readParen());
      word += "$SUB";
      continue;
    }
    if (ch === "`") {
      const end = input.indexOf("`", i + 1);
      if (end < 0) throw new ParseError("backtick tidak ditutup");
      subs.push(input.slice(i + 1, end));
      word += "$SUB";
      i = end + 1;
      continue;
    }
    word += ch;
    i++;
  }
  endSegment();
  return { segments, subs };
}

/**
 * PowerShell: backtick escapes, '' / "" quotes ("…" may hold $( … ) subexpressions), `#` and <# #> comments,
 * ; | && || separators, & call operator, ( ) { } as group boundaries, [n]> [n]>> *> redirects, 2>&1.
 * Backslash is an ordinary path character.
 */
function parsePowerShell(input: string): Parsed {
  const segments: Segment[] = [];
  const subs: string[] = [];
  let argv: string[] = [];
  let redirects: Redirect[] = [];
  let expr = false;
  let word = null as string | null;
  let wordStart = "";
  let pendingRedirect: string | null = null;
  let i = 0;

  const endWord = () => {
    if (word === null) return;
    if (pendingRedirect !== null) {
      redirects.push({ op: pendingRedirect, target: word });
      pendingRedirect = null;
    } else {
      if (argv.length === 0 && /^[$\[@'"0-9]/.test(wordStart)) expr = true;
      argv.push(word);
    }
    word = null;
  };
  const endSegment = () => {
    endWord();
    if (pendingRedirect !== null) throw new ParseError(`redirect ${pendingRedirect} tanpa target`);
    if (argv.length || redirects.length) segments.push({ argv, redirects, expr });
    argv = [];
    redirects = [];
    expr = false;
  };
  const readBalanced = (open: string, close: string): string => {
    let depth = 1;
    let out = "";
    while (i < input.length) {
      const ch = input[i];
      if (ch === "`") {
        out += ch + (input[i + 1] ?? "");
        i += 2;
        continue;
      }
      if (ch === "'") {
        const end = input.indexOf("'", i + 1);
        if (end < 0) throw new ParseError("kutip ' tidak ditutup");
        out += input.slice(i, end + 1);
        i = end + 1;
        continue;
      }
      if (ch === open) depth++;
      if (ch === close && --depth === 0) {
        i++;
        return out;
      }
      out += ch;
      i++;
    }
    throw new ParseError(`${open} tidak ditutup`);
  };
  const startWord = (ch: string) => {
    if (word === null) {
      word = "";
      wordStart = ch;
    }
  };

  while (i < input.length) {
    const ch = input[i];
    if (input.startsWith("<#", i)) {
      const end = input.indexOf("#>", i + 2);
      i = end < 0 ? input.length : end + 2;
      continue;
    }
    if (ch === "#" && word === null) {
      while (i < input.length && input[i] !== "\n") i++;
      continue;
    }
    if (ch === " " || ch === "\t" || ch === "\r") {
      endWord();
      i++;
      continue;
    }
    if (ch === "`" && (input[i + 1] === "\n" || input.startsWith("\r\n", i + 1))) {
      i += input[i + 1] === "\r" ? 3 : 2;
      continue;
    }
    // here-strings @' … '@ / @" … "@
    if (word === null && (input.startsWith("@'", i) || input.startsWith('@"', i))) {
      const q = input[i + 1];
      const end = input.indexOf(`\n${q}@`, i + 2);
      if (end < 0) throw new ParseError("here-string tidak ditutup");
      word = input.slice(input.indexOf("\n", i) + 1, end);
      wordStart = "'";
      i = end + 3;
      continue;
    }
    let fd: string | null = null;
    if (ch === ">") {
      if (word !== null && /^[1-6*]$/.test(word)) {
        fd = word;
        word = null;
      } else {
        endWord();
        fd = "";
      }
    } else if (word === null && /[1-6*]/.test(ch) && input[i + 1] === ">") {
      fd = ch;
      i++;
    }
    if (fd !== null) {
      const m = input.slice(i).match(/^(>>|>)(&[12])?/)!;
      i += m[0].length;
      if (m[2]) continue; // 2>&1, *>&1: stream merge
      pendingRedirect = fd + m[1];
      continue;
    }
    if (input.startsWith("&&", i) || input.startsWith("||", i)) {
      endSegment();
      i += 2;
      continue;
    }
    if (ch === ";" || ch === "|" || ch === "\n" || ch === "&") {
      endSegment();
      i++;
      continue;
    }
    if (ch === "$" && input[i + 1] === "(") {
      startWord("$");
      i += 2;
      subs.push(readBalanced("(", ")"));
      word += "$SUB";
      continue;
    }
    if (ch === "@" && input[i + 1] === "(" && word === null) {
      i += 2;
      subs.push(readBalanced("(", ")"));
      word = "$SUB";
      wordStart = "@";
      continue;
    }
    if ((ch === "(" || ch === ")" || ch === "{" || ch === "}") && word === null) {
      endSegment();
      i++;
      continue;
    }
    if (ch === "," && word !== null) {
      endWord();
      i++;
      continue;
    }
    startWord(ch);
    if (ch === "'") {
      i++;
      let closed = false;
      while (i < input.length) {
        if (input[i] === "'" && input[i + 1] === "'") {
          word += "'";
          i += 2;
          continue;
        }
        if (input[i] === "'") {
          closed = true;
          i++;
          break;
        }
        word += input[i++];
      }
      if (!closed) throw new ParseError("kutip ' tidak ditutup");
      continue;
    }
    if (ch === '"') {
      i++;
      let closed = false;
      while (i < input.length) {
        const c = input[i];
        if (c === "`" && i + 1 < input.length) {
          word += input[i + 1];
          i += 2;
          continue;
        }
        if (c === '"' && input[i + 1] === '"') {
          word += '"';
          i += 2;
          continue;
        }
        if (c === '"') {
          closed = true;
          i++;
          break;
        }
        if (c === "$" && input[i + 1] === "(") {
          i += 2;
          subs.push(readBalanced("(", ")"));
          word += "$SUB";
          continue;
        }
        word += c;
        i++;
      }
      if (!closed) throw new ParseError('kutip " tidak ditutup');
      continue;
    }
    if (ch === "`") {
      word += input[i + 1] ?? "";
      i += 2;
      continue;
    }
    // member access / method call on a word: keep (…) attached, e.g. $x.Delete() or [IO.File]::ReadAllText('a')
    if (ch === "(" || ch === "{") {
      const close = ch === "(" ? ")" : "}";
      i++;
      word += ch + readBalanced(ch, close) + close;
      continue;
    }
    if (ch === "[" ) {
      const end = input.indexOf("]", i);
      word += end < 0 ? input.slice(i) : input.slice(i, end + 1);
      i = end < 0 ? input.length : end + 1;
      continue;
    }
    word += ch;
    i++;
  }
  endSegment();
  return { segments, subs };
}

/** cmd.exe: ^ escapes, "…" quotes only, & && || | separators, ( ) groups, [n]> [n]>> < redirects, 2>&1. */
function parseCmd(input: string): Parsed {
  const segments: Segment[] = [];
  let argv: string[] = [];
  let redirects: Redirect[] = [];
  let word = null as string | null;
  let pendingRedirect: string | null = null;
  let i = 0;
  const endWord = () => {
    if (word === null) return;
    if (pendingRedirect !== null) {
      redirects.push({ op: pendingRedirect, target: word });
      pendingRedirect = null;
    } else argv.push(word);
    word = null;
  };
  const endSegment = () => {
    endWord();
    if (pendingRedirect !== null) throw new ParseError(`redirect ${pendingRedirect} tanpa target`);
    if (argv.length || redirects.length) segments.push({ argv, redirects });
    argv = [];
    redirects = [];
  };
  while (i < input.length) {
    const ch = input[i];
    if (ch === " " || ch === "\t" || ch === "\r") {
      endWord();
      i++;
      continue;
    }
    if (ch === "^") {
      if (input[i + 1] === "\n") {
        i += 2;
        continue;
      }
      if (word === null) word = "";
      word += input[i + 1] ?? "";
      i += 2;
      continue;
    }
    if (ch === ">" || ch === "<") {
      let fd = "";
      if (word !== null && /^\d$/.test(word)) {
        fd = word;
        word = null;
      } else endWord();
      const m = input.slice(i).match(/^(>>|>|<)(&\d)?/)!;
      i += m[0].length;
      if (m[2]) continue; // 2>&1
      pendingRedirect = fd + m[1];
      continue;
    }
    if (input.startsWith("&&", i) || input.startsWith("||", i)) {
      endSegment();
      i += 2;
      continue;
    }
    if (ch === "&" || ch === "|" || ch === "\n") {
      endSegment();
      i++;
      continue;
    }
    if ((ch === "(" || ch === ")") && word === null) {
      endSegment();
      i++;
      continue;
    }
    if (word === null) word = "";
    if (ch === '"') {
      const end = input.indexOf('"', i + 1);
      if (end < 0) throw new ParseError('kutip " tidak ditutup');
      word += input.slice(i + 1, end);
      i = end + 1;
      continue;
    }
    word += ch;
    i++;
  }
  endSegment();
  return { segments, subs: [] };
}

// ---------------------------------------------------------------- classification

const READ_ONLY_PROGRAMS = new Set([
  "ls", "ll", "la", "dir", "vdir", "cat", "tac", "head", "tail", "less", "more", "bat", "batcat",
  "grep", "egrep", "fgrep", "rg", "ag", "ack", "wc", "pwd", "echo", "printf", "which", "whereis", "type",
  "command", "file", "stat", "du", "df", "tree", "cut", "tr", "nl", "column", "diff", "cmp", "comm",
  "basename", "dirname", "realpath", "readlink", "date", "cal", "uname", "whoami", "id", "groups", "hostname",
  "uptime", "ps", "pgrep", "env", "printenv", "true", "false", "test", "[", "jq", "yq", "md5sum", "sha1sum",
  "sha256sum", "sha512sum", "shasum", "cksum", "base64", "xxd", "hexdump", "od", "strings", "fold", "fmt",
  "expand", "unexpand", "paste", "join", "rev", "seq", "yes", "sleep", "locale", "nproc", "free", "lscpu",
  "lsblk", "arch", "tty", "ldd", "nm", "objdump", "lsof", "time", "cd", "pushd", "popd", "dirs", "exit",
  "set", "alias", "history", "help", "man", "info", "tldr", "awk", "gawk", "mawk", "zcat", "gzcat", "bzcat",
  "xzcat", "zgrep", "column", "numfmt", "getconf", "ping", "host", "dig", "nslookup", "whois", "netstat", "ss",
  "lsb_release", "sw_vers", "systeminfo", "where", "get-childitem", "get-content", "select-string",
]);

/** Programs whose argument paths are written/deleted (all non-option args). */
const WRITE_ALL_ARGS = new Set([
  "rm", "rmdir", "unlink", "shred", "touch", "mkdir", "chmod", "chown", "chgrp", "truncate", "mv", "tee",
  "mkfifo", "mknod", "setfacl", "chattr", "trash", "trash-put", "del", "rd", "erase", "remove-item",
  "new-item", "set-content", "out-file",
]);

/** Programs that write only their last non-option argument (destination). */
const WRITE_LAST_ARG = new Set(["cp", "ln", "install", "rsync", "scp", "copy", "xcopy", "robocopy", "copy-item", "move-item"]);

const SYSTEM_PROGRAMS = new Set([
  "sudo", "doas", "su", "pkexec", "runas", "systemctl", "service", "launchctl", "crontab", "mount", "umount",
  "useradd", "userdel", "usermod", "passwd", "visudo", "update-alternatives", "sysctl", "modprobe", "insmod",
  "kill", "killall", "pkill", "reboot", "shutdown", "halt", "poweroff",
]);

const PACKAGE_MANAGERS = new Set([
  "apt", "apt-get", "aptitude", "dpkg", "dnf", "yum", "zypper", "pacman", "apk", "snap", "flatpak", "brew",
  "port", "choco", "winget", "scoop", "nix-env",
]);

const PKG_MUTATING = /^(install|reinstall|remove|uninstall|purge|upgrade|update|dist-upgrade|full-upgrade|autoremove|add|del|-S|-R|-U|-Syu|-Sy|-i|-r|link|unlink|tap|cask)$/;

const WRAPPERS = new Set(["env", "time", "nice", "nohup", "command", "exec", "builtin", "stdbuf", "timeout", "ionice", "caffeinate"]);

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);

const GIT_READ = new Set([
  "status", "log", "diff", "show", "rev-parse", "ls-files", "ls-tree", "ls-remote", "blame", "describe",
  "shortlog", "reflog", "grep", "cat-file", "show-ref", "whatchanged", "version", "help", "rev-list",
  "name-rev", "merge-base", "count-objects", "fsck", "verify-commit", "check-ignore", "for-each-ref",
]);

const NPM_READ = new Set(["ls", "list", "ll", "la", "view", "info", "show", "v", "outdated", "help", "explain", "why", "search", "s", "find", "root", "bin", "prefix", "ping", "doctor", "fund", "whoami", "query", "docs", "repo"]);

const VERSION_ARG = /^(--version|-v|-V|version|--help|-h|help)$/;

const SAFE_TARGETS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "nul", "nul:", "$null", "con"]);

// ---------------------------------------------------------------- PowerShell

/** Built-in aliases → cmdlet (lowercase). Unix-looking aliases (ls, rm, cat…) mean the cmdlet in PowerShell. */
const PS_ALIASES: Record<string, string> = {
  gci: "get-childitem", ls: "get-childitem", dir: "get-childitem", gc: "get-content", cat: "get-content",
  type: "get-content", sls: "select-string", gl: "get-location", pwd: "get-location", gi: "get-item",
  gp: "get-itemproperty", rvpa: "resolve-path", gps: "get-process", ps: "get-process", gsv: "get-service",
  gcm: "get-command", gm: "get-member", measure: "measure-object", sort: "sort-object", select: "select-object",
  where: "where-object", "?": "where-object", foreach: "foreach-object", "%": "foreach-object",
  ft: "format-table", fl: "format-list", fw: "format-wide", echo: "write-output", write: "write-output",
  ri: "remove-item", rm: "remove-item", rmdir: "remove-item", del: "remove-item", erase: "remove-item",
  rd: "remove-item", ni: "new-item", mkdir: "new-item", md: "new-item", sc: "set-content", ac: "add-content",
  cpi: "copy-item", cp: "copy-item", copy: "copy-item", mi: "move-item", mv: "move-item", move: "move-item",
  rni: "rename-item", ren: "rename-item", clc: "clear-content", si: "set-item", sl: "set-location",
  cd: "set-location", chdir: "set-location", pushd: "push-location", popd: "pop-location",
  iwr: "invoke-webrequest", wget: "invoke-webrequest", curl: "invoke-webrequest", irm: "invoke-restmethod",
  iex: "invoke-expression", saps: "start-process", start: "start-process", spps: "stop-process",
  kill: "stop-process", tee: "tee-object", sleep: "start-sleep", cls: "clear-host", clear: "clear-host",
  h: "get-history", history: "get-history", gal: "get-alias", gv: "get-variable", sv: "set-variable",
  set: "set-variable", ipmo: "import-module", icm: "invoke-command", sp: "set-itemproperty",
  ii: "invoke-item", epcsv: "export-csv", ipcsv: "import-csv", oh: "out-host", ogv: "out-gridview",
  gdr: "get-psdrive", gmo: "get-module", nv: "new-variable", gu: "get-unique", group: "group-object",
  compare: "compare-object", diff: "compare-object", gjb: "get-job", ghy: "get-history",
};

const PS_READ = new Set([
  "get-childitem", "get-content", "select-string", "get-location", "get-item", "get-itemproperty",
  "get-itempropertyvalue", "test-path", "resolve-path", "split-path", "join-path", "convert-path", "get-process",
  "get-service", "get-command", "get-help", "get-member", "measure-object", "sort-object", "select-object",
  "where-object", "foreach-object", "format-table", "format-list", "format-wide", "format-custom", "out-string",
  "out-host", "out-null", "out-default", "out-gridview", "write-output", "write-host", "write-verbose", "write-warning",
  "write-error", "write-information", "write-debug", "get-date", "get-host", "get-history", "get-alias",
  "get-variable", "set-variable", "new-variable", "get-module", "get-psdrive", "get-psprovider", "get-filehash",
  "get-acl", "get-computerinfo", "get-culture", "get-uiculture", "get-timezone", "get-random", "get-unique",
  "group-object", "compare-object", "convertto-json", "convertfrom-json", "convertto-csv", "convertfrom-csv",
  "convertto-html", "convertto-xml", "convertfrom-stringdata", "convertfrom-markdown", "import-csv",
  "import-clixml", "import-powershelldatafile", "get-netipaddress", "get-netadapter", "get-netipconfiguration",
  "test-connection", "test-netconnection", "resolve-dnsname", "get-volume", "get-disk", "get-ciminstance",
  "get-wmiobject", "get-eventlog", "get-winevent", "get-executionpolicy", "get-psreadlineoption", "start-sleep",
  "clear-host", "set-location", "push-location", "pop-location", "get-clipboard", "get-job", "receive-job",
  "get-error", "get-verb", "get-package", "get-installedmodule", "find-module", "find-package", "select-xml",
  "get-pscallstack", "get-runspace", "get-uptime", "get-localuser", "get-localgroup", "get-scheduledtask",
  "get-hotfix", "get-printer", "get-itemproperty", "test-json", "get-authenticodesignature", "measure-command",
  "invoke-webrequest", "invoke-restmethod", "where.exe", "whoami", "hostname", "ipconfig", "systeminfo",
  "tasklist", "findstr", "where", "ver", "nslookup", "ping", "tracert", "netstat", "git", "node", "npm",
]);

const PS_KEYWORDS = new Set([
  "if", "elseif", "else", "foreach", "for", "while", "do", "until", "switch", "try", "catch", "finally", "return",
  "exit", "break", "continue", "param", "begin", "process", "end", "throw", "trap", "function", "filter",
]);

const PS_SYSTEM = new Set([
  "set-executionpolicy", "stop-process", "stop-service", "start-service", "restart-service", "set-service",
  "new-service", "remove-service", "suspend-service", "install-module", "install-package", "install-script",
  "uninstall-module", "uninstall-package", "update-module", "update-help", "register-scheduledtask",
  "unregister-scheduledtask", "set-scheduledtask", "enable-psremoting", "add-mppreference", "set-mppreference",
  "set-netfirewallrule", "new-netfirewallrule", "set-date", "rename-computer", "add-computer", "set-timezone",
  "new-localuser", "set-localuser", "remove-localuser", "add-localgroupmember", "remove-localgroupmember",
  "install-windowsfeature", "enable-windowsoptionalfeature", "disable-windowsoptionalfeature", "add-appxpackage",
  "remove-appxpackage", "set-netipaddress", "new-netipaddress", "set-dnsclientserveraddress", "set-psrepository",
  "register-psrepository", "set-culture", "set-winsystemlocale", "set-itemproperty", "new-itemproperty",
  "remove-itemproperty",
]);

/** Parameters that take a value (so the next word is not a positional argument). */
const PS_VALUE_PARAMS = [
  "path", "literalpath", "destination", "destinationpath", "filter", "include", "exclude", "value", "name",
  "itemtype", "encoding", "filepath", "outfile", "pattern", "depth", "first", "last", "skip", "property",
  "delimiter", "credential", "erroraction", "newname", "uri", "method", "body", "headers", "argumentlist",
  "workingdirectory", "verb", "stream", "type", "width", "tail", "totalcount", "readcount", "inputobject",
  "algorithm", "scope", "contenttype", "outvariable", "errorvariable", "warningaction", "infile", "timeoutsec",
  "compressionlevel", "maximumredirection", "useragent", "proxy", "parent", "childpath", "additionalchildpath",
];

const psParamName = (a: string) => (a.startsWith("-") && a.length > 1 ? a.slice(1).replace(/:.*$/, "").toLowerCase() : null);
const psMatches = (given: string, full: string) => full === given || (given.length >= 3 && full.startsWith(given));

/** Value of -Name (prefix abbreviations allowed, also -Name:value). */
function psParam(args: string[], ...names: string[]): string | undefined {
  for (let i = 0; i < args.length; i++) {
    const n = psParamName(args[i]);
    if (!n || !names.some((full) => psMatches(n, full))) continue;
    const inline = args[i].indexOf(":");
    return inline > 0 ? args[i].slice(inline + 1) : args[i + 1];
  }
  return undefined;
}

function psPositionals(args: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const n = psParamName(args[i]);
    if (n) {
      if (!args[i].includes(":") && PS_VALUE_PARAMS.some((full) => psMatches(n, full))) i++;
      continue;
    }
    out.push(args[i]);
  }
  return out;
}

/** Paths a PowerShell cmdlet writes to (empty = none / not a writer). */
function psWriteTargets(name: string, args: string[]): string[] | null {
  const pos = psPositionals(args);
  const pathArg = () => psParam(args, "path", "literalpath", "lp", "pspath") ?? pos[0];
  switch (name) {
    case "remove-item":
    case "clear-content":
    case "clear-item":
    case "rename-item":
    case "set-item": {
      const named = psParam(args, "path", "literalpath", "lp", "pspath");
      return named ? [named] : pos;
    }
    case "new-item": {
      const base = pathArg();
      const n = psParam(args, "name");
      return [n ? `${base ?? "."}/${n}` : base ?? "."];
    }
    case "set-content":
    case "add-content":
    case "export-csv":
    case "export-clixml":
    case "start-transcript":
      return [pathArg()].filter(Boolean) as string[];
    case "out-file":
    case "tee-object": {
      const t = psParam(args, "filepath", "literalpath", "path") ?? pos[0];
      if (name === "tee-object" && psParam(args, "variable")) return [];
      return t ? [t] : [];
    }
    case "copy-item": {
      const d = psParam(args, "destination");
      return d ? [d] : pos.length >= 2 ? [pos[pos.length - 1]] : [];
    }
    case "move-item": {
      const src = psParam(args, "path", "literalpath");
      const d = psParam(args, "destination");
      return [src, d, ...pos].filter(Boolean) as string[];
    }
    case "invoke-webrequest":
    case "invoke-restmethod": {
      const o = psParam(args, "outfile");
      return o ? [o] : [];
    }
    case "expand-archive":
    case "compress-archive": {
      const d = psParam(args, "destinationpath") ?? pos[1];
      return d ? [d] : name === "expand-archive" ? ["."] : [];
    }
    default:
      return null;
  }
}

/** .NET calls that change files or machine state, e.g. [IO.File]::WriteAllText(…), $f.Delete() */
const PS_DOTNET_WRITE =
  /::(WriteAll\w*|AppendAll\w*|Delete|Move|Copy|Create\w*|Replace|Encrypt|Decrypt|SetEnvironmentVariable|SetAttributes|SetLastWriteTime\w*|SetCreationTime\w*)\s*\(|\.(Delete|MoveTo|CopyTo|Create|CreateText|AppendText|OpenWrite|WriteAllText|Save|SetValue|DeleteValue|DeleteSubKey\w*)\s*\(/i;

function checkPsSegment(seg: Segment, c: Ctx): ShellPolicyResult {
  let argv = seg.argv;
  // $x = <command> / $x += …  → check the command part
  if (seg.expr && argv.length) {
    const assign = argv[0].match(/^\$[\w:]+([+\-*/]?=)(.*)$/);
    if (assign) argv = assign[2] ? [assign[2], ...argv.slice(1)] : argv.slice(1);
    else if (/^[+\-*/]?=$/.test(argv[1] ?? "")) argv = argv.slice(2);
    else {
      const text = argv.join(" ");
      if (PS_DOTNET_WRITE.test(text)) return { ok: false, reason: `operasi .NET yang mengubah file/sistem (${text.slice(0, 80)})` };
      if (/^\$env:\w+$/i.test(argv[0]) || /^\$/.test(argv[0]) || /^[\['"0-9@]/.test(argv[0])) return { ok: true };
    }
    if (!argv.length) return { ok: true };
    if (/^[$\['"0-9@]/.test(argv[0])) {
      const text = argv.join(" ");
      return PS_DOTNET_WRITE.test(text) ? { ok: false, reason: `operasi .NET yang mengubah file/sistem (${text.slice(0, 80)})` } : { ok: true };
    }
  }
  const raw = argv.join(" ");
  if (PS_DOTNET_WRITE.test(raw)) return { ok: false, reason: `operasi .NET yang mengubah file/sistem (${raw.slice(0, 80)})` };
  const { name, args } = program(argv, c);
  if (!name || PS_KEYWORDS.has(name)) return { ok: true };

  // nested shells
  const nested = nestedShell(name, args);
  if (nested) return nested.command === null ? { ok: false, reason: nested.reason } : analyze(nested.command, { ...c, dialect: nested.dialect, depth: c.depth + 1 });

  if (name === "set-location" || name === "push-location") {
    const dest = psParam(args, "path", "literalpath") ?? psPositionals(args)[0] ?? "~";
    c.cwd = expandPath(dest, c) ?? "/__unknown__";
    return { ok: true };
  }
  if (name === "invoke-expression") return { ok: false, reason: "`Invoke-Expression` menjalankan teks sebagai kode — tidak bisa diperiksa" };
  if (name === "start-process" && /runas/i.test(psParam(args, "verb") ?? "")) return { ok: false, reason: "`Start-Process -Verb RunAs` berjalan sebagai administrator" };

  const targets = psWriteTargets(name, args);
  if (c.mode === "read-only") {
    if (targets === null && ((PS_READ.has(name) && !TOOLCHAIN.has(name)) || readOnlyCommand(name, args))) return { ok: true };
    if (targets !== null && targets.length === 0 && (name === "invoke-webrequest" || name === "invoke-restmethod" || name === "tee-object")) return { ok: true };
    return { ok: false, reason: `\`${raw.slice(0, 120)}\` mungkin mengubah file` };
  }
  // workspace-write
  if (PS_SYSTEM.has(name)) return { ok: false, reason: `\`${name}\` mengubah sistem / layanan / registry` };
  const sys = systemReason(name, args) ?? winSystemReason(name, args);
  if (sys) return { ok: false, reason: sys };
  if (cwdOutside(c) && !PS_READ.has(name)) return { ok: false, reason: `menjalankan \`${name}\` di folder di luar workspace (${cwdLabel(c)})` };
  for (const t of targets ?? []) {
    const out = outside(t, c);
    if (out) return { ok: false, reason: `\`${name}\` mengubah file di luar workspace (${out})` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- cmd.exe

const CMD_READ = new Set([
  "dir", "type", "findstr", "find", "where", "ver", "vol", "echo", "cd", "chdir", "set", "tree", "more", "sort",
  "fc", "comp", "hostname", "whoami", "ipconfig", "systeminfo", "tasklist", "path", "rem", "title", "cls", "pushd",
  "popd", "ping", "tracert", "nslookup", "netstat", "getmac", "date", "time", "chcp", "certutil", "exit", "goto",
  "if", "for", "setlocal", "endlocal", "pause", "timeout", "help", "doskey", "wmic", "driverquery", "assoc", "ftype",
  "attrib", "query", "qprocess", "whoami", "git", "node", "npm",
]);

const CMD_WRITE_ALL = new Set(["del", "erase", "rd", "rmdir", "md", "mkdir", "ren", "rename", "move", "mklink", "compact", "cipher"]);

const cmdPositional = (args: string[]) => args.filter((a) => !/^\/[a-z0-9?]{1,6}(:.*)?$/i.test(a) && !(a.startsWith("-") && a.length > 1));

function winSystemReason(name: string, args: string[]): string | null {
  const sub = (args.find((a) => !a.startsWith("/") && !a.startsWith("-")) ?? "").toLowerCase();
  switch (name) {
    case "reg":
      return sub === "query" || sub === "compare" || sub === "export" ? null : `\`reg ${sub}\` mengubah registry`;
    case "setx":
      return "`setx` mengubah environment variable permanen";
    case "sc":
      return ["query", "queryex", "qc", "getdisplayname", "getkeyname", "enumdepend"].includes(sub) ? null : `\`sc ${sub}\` mengubah layanan Windows`;
    case "net":
      return ["view", "statistics", "config", "time"].includes(sub) || (args.length === 1 && ["user", "localgroup", "share", "use", "start", "session"].includes(sub))
        ? null
        : `\`net ${args.join(" ")}\` mengubah pengguna/layanan/jaringan`;
    case "netsh":
      return args.some((a) => /^(show|dump)$/i.test(a)) ? null : "`netsh` mengubah konfigurasi jaringan";
    case "schtasks":
      return args.some((a) => /^\/query$/i.test(a)) ? null : "`schtasks` mengubah task terjadwal";
    case "icacls":
      return args.some((a) => /^\/(grant|deny|remove|reset|setowner|setintegritylevel|restore)/i.test(a)) ? "`icacls` mengubah izin file" : null;
    case "takeown":
    case "taskkill":
    case "runas":
    case "shutdown":
    case "bcdedit":
    case "diskpart":
    case "format":
    case "sfc":
    case "dism":
    case "powercfg":
      return `\`${name}\` mengubah sistem / berjalan dengan hak lain`;
    case "wmic":
      return args.some((a) => /^(call|delete|create|set)$/i.test(a)) ? "`wmic` mengubah sistem" : null;
    default:
      return null;
  }
}

function checkCmdSegment(seg: Segment, c: Ctx): ShellPolicyResult {
  const { name, args } = program(seg.argv, c);
  if (!name || name === "::") return { ok: true };
  const raw = seg.argv.join(" ");
  const nested = nestedShell(name, args);
  if (nested) return nested.command === null ? { ok: false, reason: nested.reason } : analyze(nested.command, { ...c, dialect: nested.dialect, depth: c.depth + 1 });
  if (name === "cd" || name === "chdir" || name === "pushd") {
    const dest = cmdPositional(args).join(" ");
    if (dest) c.cwd = expandPath(dest, c) ?? "/__unknown__";
    return { ok: true };
  }
  const pos = cmdPositional(args);
  let targets: string[] | null = null;
  if (CMD_WRITE_ALL.has(name)) targets = name === "mklink" ? pos.slice(0, 1) : name === "ren" || name === "rename" ? pos.slice(0, 1) : pos;
  else if (name === "copy") targets = pos.length >= 2 ? [pos[pos.length - 1]] : ["."];
  else if (name === "xcopy" || name === "robocopy") targets = pos[1] ? [pos[1]] : ["."];
  else if (name === "attrib" && args.some((a) => /^[+-][rahsi]$/i.test(a))) targets = pos.filter((a) => !/^[+-]/.test(a));
  if (c.mode === "read-only") {
    if (targets === null && !winSystemReason(name, args) && ((CMD_READ.has(name) && !TOOLCHAIN.has(name)) || readOnlyCommand(name, args))) return { ok: true };
    return { ok: false, reason: `\`${raw.slice(0, 120)}\` mungkin mengubah file` };
  }
  const sys = winSystemReason(name, args) ?? systemReason(name, args);
  if (sys) return { ok: false, reason: sys };
  if (cwdOutside(c) && !CMD_READ.has(name)) return { ok: false, reason: `menjalankan \`${name}\` di folder di luar workspace (${cwdLabel(c)})` };
  for (const t of targets ?? []) {
    const out = outside(t, c);
    if (out) return { ok: false, reason: `\`${name}\` mengubah file di luar workspace (${out})` };
  }
  return { ok: true };
}

// ---------------------------------------------------------------- shared helpers

/** Listed as "read" for PowerShell/cmd but only safe for some subcommands → defer to readOnlyCommand */
const TOOLCHAIN = new Set(["git", "node", "npm"]);

/** powershell -Command "…", pwsh -c '…', cmd /c "…", bash -c "…" → the inner command and its dialect. */
function nestedShell(name: string, args: string[]): { command: string | null; dialect: ShellDialect; reason?: string } | null {
  if (name === "powershell" || name === "pwsh") {
    const enc = args.findIndex((a) => /^-(e|ec|enc|encodedcommand)$/i.test(a));
    if (enc >= 0) return { command: null, dialect: "powershell", reason: "`-EncodedCommand` tidak bisa diperiksa" };
    const ci = args.findIndex((a) => /^-(c|command)$/i.test(a));
    if (ci >= 0) return { command: args.slice(ci + 1).join(" "), dialect: "powershell" };
    const fi = args.findIndex((a) => /^-(f|file)$/i.test(a));
    if (fi >= 0) return { command: null, dialect: "powershell", reason: `menjalankan script PowerShell ${args[fi + 1] ?? ""}`.trim() };
    const rest = args.filter((a) => !a.startsWith("-"));
    return rest.length ? { command: rest.join(" "), dialect: "powershell" } : { command: null, dialect: "powershell", reason: "shell PowerShell interaktif" };
  }
  if (name === "cmd") {
    const ci = args.findIndex((a) => /^\/[ck]$/i.test(a));
    if (ci >= 0) return { command: args.slice(ci + 1).join(" "), dialect: "cmd" };
    return { command: null, dialect: "cmd", reason: "shell cmd interaktif" };
  }
  return null;
}

const cwdOutside = (c: Ctx) => c.cwd === "/__unknown__" || (!insideRoot(c.cwd, c.root, c.p) && !inTemp(c.cwd, c));
const cwdLabel = (c: Ctx) => (c.cwd === "/__unknown__" ? "folder tidak bisa dipastikan" : c.cwd);

export interface ShellPolicyResult {
  ok: boolean;
  /** Why approval is needed (Indonesian, shown on the approval card) */
  reason?: string;
}

interface Ctx {
  mode: AccessMode;
  root: string;
  cwd: string;
  home: string;
  tmp: string;
  depth: number;
  dialect: ShellDialect;
  /** Path semantics of the machine (win32 → drive letters, case-insensitive) */
  p: path.PlatformPath;
  win: boolean;
}

const baseName = (name: string) =>
  name.replace(/^.*[\\/]/, "").toLowerCase().replace(/\.(exe|cmd|bat|com)$/, "");

function program(argv: string[], c?: Ctx): { name: string; args: string[] } {
  if (c && c.dialect !== "posix") {
    let name = baseName((argv[0] ?? "").replace(/^@/, ""));
    if (c.dialect === "powershell") name = PS_ALIASES[name] ?? name;
    return { name, args: argv.slice(1) };
  }
  let i = 0;
  // env assignments: FOO=bar cmd
  while (i < argv.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(argv[i])) i++;
  let name = argv[i] ?? "";
  let args = argv.slice(i + 1);
  // wrappers: env, time, nice, nohup, timeout 10 …
  for (let guard = 0; guard < 4 && WRAPPERS.has(path.basename(name)); guard++) {
    const w = path.basename(name);
    let j = 0;
    while (j < args.length && (args[j].startsWith("-") || /^[A-Za-z_][A-Za-z0-9_]*=/.test(args[j]))) j++;
    if (w === "timeout" && j < args.length && /^\d/.test(args[j])) j++;
    if (j >= args.length) break; // `env` alone → prints env (read-only)
    name = args[j];
    args = args.slice(j + 1);
  }
  return { name: path.basename(name).toLowerCase().replace(/\.exe$/, ""), args };
}

const positional = (args: string[]) => args.filter((a) => a !== "--" && !(a.startsWith("-") && a.length > 1));

/** Resolve a path argument to an absolute path; null when it depends on something unknown ($var, %VAR%). */
function expandPath(p: string, c: Ctx): string | null {
  let t = p;
  if (t === "~" || t.startsWith("~/") || t.startsWith("~\\")) t = c.home + t.slice(1);
  const vars: [RegExp, string][] = [
    [/^(\$HOME\b|\$\{HOME\}|\$env:(USERPROFILE|HOME)\b|%USERPROFILE%|%HOMEDRIVE%%HOMEPATH%)/i, c.home],
    [/^(\$env:(TEMP|TMP)\b|%(TEMP|TMP)%|\$TMPDIR\b|\$\{TMPDIR\})/i, c.tmp],
    [/^(\$PWD\b|\$\{PWD\}|%CD%)/i, c.cwd],
    [/^\$PSScriptRoot\b/i, c.cwd],
  ];
  for (const [re, val] of vars) t = t.replace(re, val);
  if (/\$|%[A-Za-z_][\w()]*%/.test(t)) return null; // unresolved variable / substitution
  if (c.win && /^\/[a-z]\//i.test(t)) t = `${t[1]}:${t.slice(2)}`; // Git Bash /c/Users → C:/Users
  return c.p.resolve(c.cwd, t);
}

function insideRoot(abs: string, root: string, p: path.PlatformPath): boolean {
  const rel = p.relative(root, abs);
  return rel === "" || (!rel.startsWith("..") && !p.isAbsolute(rel));
}

function inTemp(abs: string, c: Ctx): boolean {
  if (insideRoot(abs, c.tmp, c.p)) return true;
  return !c.win && /^\/tmp(\/|$)|^\/var\/tmp(\/|$)/.test(abs);
}

const isSafeTarget = (t: string) => SAFE_TARGETS.has(t) || SAFE_TARGETS.has(t.toLowerCase());

/** null = fine; string = reason it leaves the workspace */
function outside(p: string, c: Ctx): string | null {
  if (isSafeTarget(p) || p === "-" || /^\/dev\/fd\/\d+$/.test(p)) return null;
  // PowerShell provider paths (HKLM:\…, Env:, Cert:, Variable:) are never inside the workspace
  const provider = p.match(/^([A-Za-z][A-Za-z]+):/);
  if (provider && c.dialect !== "posix") return `${provider[1]}: (registry/provider PowerShell)`;
  const abs = expandPath(p, c);
  if (abs === null) return `${p} (path tidak bisa dipastikan)`;
  if (inTemp(abs, c)) return null;
  return insideRoot(abs, c.root, c.p) ? null : abs;
}

function readOnlyCommand(name: string, args: string[]): boolean {
  if (args.length === 1 && VERSION_ARG.test(args[0])) return true;
  if (args.length === 0 && ["node", "python", "python3", "npm", "git"].includes(name)) return false;
  switch (name) {
    case "find":
      return !args.some((a) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(a));
    case "fd":
    case "fdfind":
      return !args.some((a) => /^(-x|-X|--exec|--exec-batch)$/.test(a));
    case "sed":
      return !args.some((a) => /^(-i|--in-place)/.test(a) || /^-[a-zA-Z]*i/.test(a));
    case "sort":
      return !args.some((a) => /^(-o|--output)/.test(a));
    case "uniq":
      return positional(args).length <= 1;
    case "awk":
    case "gawk":
    case "mawk":
      // awk programs can write files with print > "f" or system(); allow only simple field printing
      return !args.some((a) => /system\s*\(|>\s*"|\|\s*"|getline|-i\s*inplace/.test(a));
    case "curl":
      return !args.some((a) => /^(-o|-O|--output|--remote-name|-D|--dump-header|-c|--cookie-jar|--create-dirs)/.test(a) || /^-[a-zA-Z]*[oO]$/.test(a));
    case "git": {
      const sub = args.find((a) => !a.startsWith("-"));
      if (!sub) return args.every((a) => VERSION_ARG.test(a));
      const rest = args.slice(args.indexOf(sub) + 1);
      if (GIT_READ.has(sub)) return true;
      if (sub === "branch" || sub === "tag") {
        const mutating = /^(-d|-D|-m|-M|-c|-C|-f|-a|-s|-u|--delete|--move|--copy|--force|--annotate|--sign|--set-upstream-to.*|--unset-upstream|--edit-description|--track|--no-track)$/;
        if (rest.some((a) => mutating.test(a))) return false;
        const listing = rest.some((a) => /^(-l|--list|-a|-r|--all|--remotes|--show-current|--contains|--merged|--no-merged|--points-at)$/.test(a));
        return listing || positional(rest).length === 0;
      }
      if (sub === "remote") return rest.length === 0 || rest[0] === "-v" || rest[0] === "show" || rest[0] === "get-url";
      if (sub === "stash") return rest[0] === "list" || rest[0] === "show";
      if (sub === "config") return rest.some((a) => /^(--get|--get-all|--get-regexp|--list|-l)$/.test(a));
      if (sub === "worktree") return rest[0] === "list";
      if (sub === "submodule") return rest.length === 0 || rest[0] === "status";
      return false;
    }
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun": {
      const sub = args.find((a) => !a.startsWith("-"));
      if (!sub) return args.every((a) => VERSION_ARG.test(a));
      if (NPM_READ.has(sub)) return true;
      if (sub === "config") return ["get", "list", "ls"].includes(args[args.indexOf(sub) + 1] ?? "");
      if (sub === "audit") return !args.includes("fix");
      return false;
    }
    case "pip":
    case "pip3":
    case "uv": {
      const sub = args.find((a) => !a.startsWith("-"));
      return ["list", "show", "freeze", "check", "search", "help", "index"].includes(sub ?? "") || (!sub && args.every((a) => VERSION_ARG.test(a)));
    }
    case "docker":
    case "podman": {
      const sub = args.find((a) => !a.startsWith("-"));
      return ["ps", "images", "logs", "inspect", "version", "info", "stats", "top", "history", "port"].includes(sub ?? "");
    }
    default:
      return READ_ONLY_PROGRAMS.has(name);
  }
}

/** Approval reason for things that are outside even workspace-write (system / global changes). */
function systemReason(name: string, args: string[]): string | null {
  if (SYSTEM_PROGRAMS.has(name)) return `\`${name}\` mengubah sistem / berjalan dengan hak lain`;
  if (PACKAGE_MANAGERS.has(name)) {
    const sub = args.find((a) => !a.startsWith("-") || PKG_MUTATING.test(a));
    if (sub && PKG_MUTATING.test(sub)) return `\`${name} ${sub}\` memasang/mengubah paket sistem`;
    return null;
  }
  if (["npm", "pnpm", "bun"].includes(name)) {
    if (args.some((a) => a === "-g" || a === "--global" || a === "--location=global")) return `\`${name}\` global (-g) menulis di luar workspace`;
  }
  if (name === "yarn" && args[0] === "global") return "`yarn global` menulis di luar workspace";
  if ((name === "pip" || name === "pip3" || name === "uv") && args.some((a) => /^(install|uninstall)$/.test(a))) {
    if (args.some((a) => /^(--target|-t)$/.test(a))) return null; // checked as path below
    if (process.env.VIRTUAL_ENV) return null;
    return `\`${name} install\` di luar virtualenv menulis ke Python sistem/user`;
  }
  if (["cargo", "go", "gem", "pipx", "rustup", "nvm", "sdk"].includes(name) && args.some((a) => /^(install|uninstall|default|use)$/.test(a))) {
    return `\`${name} ${args.find((a) => /^(install|uninstall|default|use)$/.test(a))}\` menulis di luar workspace`;
  }
  if (name === "git" && args.some((a) => a === "--global" || a === "--system")) return "`git config --global/--system` mengubah konfigurasi di luar workspace";
  return null;
}

/** Paths a command writes to, for workspace-write checks. */
function writeTargets(name: string, args: string[]): string[] {
  const pos = positional(args);
  if (WRITE_ALL_ARGS.has(name)) {
    if (name === "chmod" || name === "chown" || name === "chgrp" || name === "setfacl" || name === "chattr") return pos.slice(1);
    if (name === "truncate") return pos.filter((a) => !/^\d+[KMGkmg]?$/.test(a));
    return pos;
  }
  if (WRITE_LAST_ARG.has(name)) {
    const ti = args.findIndex((a) => a === "-t" || a === "--target-directory");
    const t = ti >= 0 ? args[ti + 1] : pos.length >= 2 ? pos[pos.length - 1] : undefined;
    if (!t) return [];
    if ((name === "rsync" || name === "scp") && /^[^/]*:/.test(t)) return []; // remote host
    return [t];
  }
  if (name === "sed" && args.some((a) => /^(-i|--in-place)/.test(a) || /^-[a-zA-Z]*i/.test(a))) {
    // sed -i 's/a/b/' file…  (first positional is the script unless -e/-f given)
    const hasScriptFlag = args.some((a) => a === "-e" || a === "-f");
    return hasScriptFlag ? pos : pos.slice(1);
  }
  if (name === "find" && args.some((x) => /^-(delete|exec|execdir|ok|okdir|fprint|fprint0|fprintf|fls)$/.test(x))) {
    // search roots come before the first expression token
    const roots: string[] = [];
    for (const x of args) {
      if (x.startsWith("-") || x === "(" || x === "!") break;
      roots.push(x);
    }
    return roots.length ? roots : ["."];
  }
  if (name === "dd") return args.filter((a) => a.startsWith("of=")).map((a) => a.slice(3));
  if (name === "sort") {
    const i = args.findIndex((a) => a === "-o" || a === "--output");
    return i >= 0 && args[i + 1] ? [args[i + 1]] : args.filter((a) => a.startsWith("--output=")).map((a) => a.slice(9));
  }
  if (name === "curl" || name === "wget") {
    const out: string[] = [];
    args.forEach((a, i) => {
      if (["-o", "--output", "-O", "--output-document", "-P", "--directory-prefix"].includes(a) && args[i + 1] && a !== "-O") out.push(args[i + 1]);
      if (name === "wget" && a === "-O" && args[i + 1]) out.push(args[i + 1]);
    });
    return out;
  }
  if (name === "tar") {
    const i = args.findIndex((a) => a === "-C" || a === "--directory");
    return i >= 0 && args[i + 1] ? [args[i + 1]] : [];
  }
  if (name === "unzip") {
    const i = args.indexOf("-d");
    return i >= 0 && args[i + 1] ? [args[i + 1]] : [];
  }
  if (name === "git") {
    const out: string[] = [];
    const ci = args.indexOf("-C");
    if (ci >= 0 && args[ci + 1]) out.push(args[ci + 1]);
    const sub = args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-C");
    if (sub === "clone") {
      const p = positional(args.slice(args.indexOf("clone") + 1));
      if (p[1]) out.push(p[1]);
    }
    if (sub === "worktree" && args.includes("add")) {
      const p = positional(args.slice(args.indexOf("add") + 1));
      if (p[0]) out.push(p[0]);
    }
    return out;
  }
  if (["npm", "pnpm", "yarn", "bun"].includes(name)) {
    const out: string[] = [];
    args.forEach((a, i) => {
      if ((a === "--prefix" || a === "-C" || a === "--cwd" || a === "--dir") && args[i + 1]) out.push(args[i + 1]);
    });
    return out;
  }
  if (name === "pip" || name === "pip3" || name === "uv") {
    const i = args.findIndex((a) => a === "--target" || a === "-t");
    return i >= 0 && args[i + 1] ? [args[i + 1]] : [];
  }
  return [];
}

function checkSegment(seg: Segment, c: Ctx): ShellPolicyResult {
  // write redirects
  for (const r of seg.redirects) {
    if (r.op.includes("<") && !r.op.includes(">")) continue; // input
    if (c.mode === "read-only") {
      if (isSafeTarget(r.target)) continue;
      return { ok: false, reason: `menulis ke file lewat redirect (${r.op} ${r.target})` };
    }
    const out = outside(r.target, c);
    if (out) return { ok: false, reason: `menulis di luar workspace lewat redirect (${r.op} ${out})` };
  }
  if (!seg.argv.length) return { ok: true };

  if (c.dialect !== "posix") {
    // bash -c "…" called from PowerShell/cmd (Git Bash, WSL)
    const n = baseName(seg.argv[0]);
    if (SHELLS.has(n)) {
      const ci = seg.argv.findIndex((a) => a === "-c" || /^-[a-z]*c$/.test(a));
      if (ci >= 0 && seg.argv[ci + 1] !== undefined) return analyze(seg.argv[ci + 1], { ...c, dialect: "posix", depth: c.depth + 1 });
    }
    return c.dialect === "powershell" ? checkPsSegment(seg, c) : checkCmdSegment(seg, c);
  }

  const { name, args } = program(seg.argv);
  if (!name) return { ok: true };

  // powershell -Command "…" / cmd /c "…" from a POSIX shell (Git Bash, pwsh on Linux)
  const nested = nestedShell(name, args);
  if (nested) return nested.command === null ? { ok: false, reason: nested.reason } : analyze(nested.command, { ...c, dialect: nested.dialect, depth: c.depth + 1 });

  // nested shells: bash -c "…", sh -c '…'
  if (SHELLS.has(name)) {
    const ci = args.findIndex((a) => a === "-c" || /^-[a-z]*c$/.test(a));
    if (ci >= 0 && args[ci + 1] !== undefined) return analyze(args[ci + 1], { ...c, depth: c.depth + 1 });
    if (args.length === 0) return { ok: c.mode !== "read-only", reason: `shell interaktif \`${name}\`` };
    // bash script.sh → runs arbitrary code
    if (c.mode === "read-only") return { ok: false, reason: `menjalankan script \`${seg.argv.join(" ")}\`` };
  }
  // xargs <cmd>: the command receives stdin arguments
  if (name === "xargs") {
    let j = 0;
    while (j < args.length && args[j].startsWith("-")) {
      if (/^-(I|n|P|L|d|E|s|a)$/.test(args[j])) j++;
      j++;
    }
    const inner = args.slice(j);
    if (!inner.length) return { ok: true };
    const r = checkSegment({ argv: inner, redirects: [] }, c);
    if (!r.ok) return r;
    const innerName = program(inner).name;
    if (c.mode !== "danger-full-access" && (WRITE_ALL_ARGS.has(innerName) || WRITE_LAST_ARG.has(innerName))) {
      return { ok: false, reason: `\`xargs ${innerName}\` mengubah file dari daftar yang tidak bisa diperiksa` };
    }
    return { ok: true };
  }

  if (name === "cd" || name === "pushd") {
    const dest = args.find((a) => !a.startsWith("-")) ?? "~";
    const abs = expandPath(dest, c);
    c.cwd = abs ?? c.cwd;
    if (abs === null && c.mode !== "danger-full-access") c.cwd = "/__unknown__";
    return { ok: true };
  }

  if (c.mode === "read-only") {
    if (!readOnlyCommand(name, args)) {
      return { ok: false, reason: `\`${[name, ...args].join(" ").slice(0, 120)}\` mungkin mengubah file` };
    }
    return { ok: true };
  }

  // workspace-write
  const sys = systemReason(name, args);
  if (sys) return { ok: false, reason: sys };
  if (cwdOutside(c) && !readOnlyCommand(name, args)) {
    return { ok: false, reason: `menjalankan \`${name}\` di folder di luar workspace (${cwdLabel(c)})` };
  }
  for (const t of writeTargets(name, args)) {
    const out = outside(t, c);
    if (out) return { ok: false, reason: `\`${name}\` mengubah file di luar workspace (${out})` };
  }
  return { ok: true };
}

function analyze(command: string, c: Ctx): ShellPolicyResult {
  if (c.depth > 4) return { ok: false, reason: "perintah bersarang terlalu dalam untuk diperiksa" };
  let parsed: Parsed;
  try {
    parsed = parseCommand(command, c.dialect);
  } catch (e) {
    return { ok: false, reason: `perintah tidak bisa diperiksa (${(e as Error).message})` };
  }
  for (const sub of parsed.subs) {
    const r = analyze(sub, { ...c, depth: c.depth + 1 });
    if (!r.ok) return r;
  }
  for (const seg of parsed.segments) {
    const r = checkSegment(seg, c);
    if (!r.ok) return r;
  }
  return { ok: true };
}

/** Does `command` fit `mode`? (danger-full-access always does) */
export function checkShellCommand(
  command: string,
  mode: AccessMode,
  workspaceDir: string,
  opts: { home?: string; tmp?: string; dialect?: ShellDialect; platform?: NodeJS.Platform } = {}
): ShellPolicyResult {
  if (mode === "danger-full-access") return { ok: true };
  const win = (opts.platform ?? process.platform) === "win32";
  const p = win ? path.win32 : path.posix;
  const root = p.resolve(workspaceDir);
  return analyze(command, {
    mode,
    root,
    cwd: root,
    home: opts.home ?? os.homedir(),
    tmp: opts.tmp ?? os.tmpdir(),
    depth: 0,
    dialect: opts.dialect ?? "posix",
    p,
    win,
  });
}
