import os from "node:os";
import path from "node:path";
import { ACCESS_MODES, DEFAULT_ACCESS_MODE, type AccessMode } from "@rune/shared";

/**
 * Workspace access modes, DSH vocabulary, enforced by Rune's own command policy (no OS sandbox).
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
  if (mode === "read-only") {
    return (
      `Workspace access mode: READ-ONLY (${ws}). read_file/search_files work; shell is for read-only commands ` +
      "(ls, cat, grep, find, git status/log/diff, …). Commands that may change files need the user's approval — " +
      "prefer reading, and suggest the user switch to Workspace mode when changes are needed."
    );
  }
  if (mode === "workspace-write") {
    return (
      `Workspace access mode: WORKSPACE (${ws}). Shell may create/modify files only inside this folder. ` +
      "Writing outside it, sudo, global installs (npm -g, pip install, brew/apt) need the user's approval."
    );
  }
  return `Workspace access mode: FULL ACCESS (${ws}). Shell runs without path restrictions; destructive commands are still blocked.`;
}

// ---------------------------------------------------------------- lexer

interface Redirect {
  op: string;
  target: string;
}

interface Segment {
  argv: string[];
  redirects: Redirect[];
}

interface Parsed {
  segments: Segment[];
  /** Bodies of $(…) and `…` — analyzed as commands of their own */
  subs: string[];
}

class ParseError extends Error {}

const OPS = ["&&", "||", ";;", "|&", ";", "|", "&", "\n"];

/** Split a command line into simple commands with their redirects. Quotes are removed. */
export function parseCommand(input: string): Parsed {
  const segments: Segment[] = [];
  const subs: string[] = [];
  let argv: string[] = [];
  let redirects: Redirect[] = [];
  let word: string | null = null;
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

const SAFE_TARGETS = new Set(["/dev/null", "/dev/stdout", "/dev/stderr", "/dev/tty", "nul", "NUL", "$null"]);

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
  depth: number;
}

function program(argv: string[]): { name: string; args: string[] } {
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

function expandPath(p: string, c: Ctx): string | null {
  let t = p;
  if (t === "~" || t.startsWith("~/")) t = c.home + t.slice(1);
  t = t.replace(/^\$HOME\b|^\$\{HOME\}/, c.home);
  if (/\$/.test(t)) return null; // unresolved variable / substitution
  return path.resolve(c.cwd, t);
}

function insideRoot(abs: string, root: string): boolean {
  const rel = path.relative(root, abs);
  return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
}

/** null = fine; string = reason it leaves the workspace */
function outside(p: string, c: Ctx): string | null {
  if (SAFE_TARGETS.has(p) || p === "-" || /^\/dev\/fd\/\d+$/.test(p)) return null;
  const abs = expandPath(p, c);
  if (abs === null) return `${p} (path tidak bisa dipastikan)`;
  if (/^\/tmp(\/|$)|^\/var\/tmp(\/|$)/.test(abs) || insideRoot(abs, os.tmpdir())) return null;
  return insideRoot(abs, c.root) ? null : abs;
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
      if (SAFE_TARGETS.has(r.target)) continue;
      return { ok: false, reason: `menulis ke file lewat redirect (${r.op} ${r.target})` };
    }
    const out = outside(r.target, c);
    if (out) return { ok: false, reason: `menulis di luar workspace lewat redirect (${r.op} ${out})` };
  }
  if (!seg.argv.length) return { ok: true };

  const { name, args } = program(seg.argv);
  if (!name) return { ok: true };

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
  const cwdOutside = !insideRoot(c.cwd, c.root) && !insideRoot(c.cwd, os.tmpdir()) && !/^\/tmp(\/|$)/.test(c.cwd);
  if (cwdOutside && !readOnlyCommand(name, args)) {
    return { ok: false, reason: `menjalankan \`${name}\` di folder di luar workspace (${c.cwd === "/__unknown__" ? "folder tidak bisa dipastikan" : c.cwd})` };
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
    parsed = parseCommand(command);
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
  opts: { home?: string } = {}
): ShellPolicyResult {
  if (mode === "danger-full-access") return { ok: true };
  const root = path.resolve(workspaceDir);
  return analyze(command, { mode, root, cwd: root, home: opts.home ?? os.homedir(), depth: 0 });
}
