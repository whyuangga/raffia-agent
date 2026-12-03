import { describe, it, expect, afterEach } from "vitest";
import { mkdtemp, rm, readFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AccessMode } from "@raffia/shared";
import { checkShellCommand, normalizeAccessMode, parseCommand, modePrompt } from "../src/access.js";
import { runShell } from "../src/shell.js";

const WS = "/home/u/proj";
const HOME = "/home/u";
const check = (mode: AccessMode, cmd: string) => checkShellCommand(cmd, mode, WS, { home: HOME });
const ok = (mode: AccessMode, cmd: string) => expect(check(mode, cmd), `${mode}: ${cmd}`).toMatchObject({ ok: true });
const ask = (mode: AccessMode, cmd: string, reason?: RegExp) => {
  const r = check(mode, cmd);
  expect(r.ok, `${mode}: ${cmd} should need approval`).toBe(false);
  if (reason) expect(r.reason).toMatch(reason);
};

describe("access mode normalization", () => {
  it("defaults to workspace-write and maps the legacy trust flag", () => {
    expect(normalizeAccessMode(undefined)).toBe("workspace-write");
    expect(normalizeAccessMode("nonsense")).toBe("workspace-write");
    expect(normalizeAccessMode("read-only")).toBe("read-only");
    expect(normalizeAccessMode("danger-full-access")).toBe("danger-full-access");
    expect(normalizeAccessMode(undefined, true)).toBe("workspace-write");
    expect(normalizeAccessMode(undefined, false)).toBe("read-only");
    expect(normalizeAccessMode("danger-full-access", false)).toBe("danger-full-access");
    expect(modePrompt("read-only", WS)).toMatch(/READ-ONLY/);
  });
});

describe("command parser", () => {
  it("splits pipelines, lists, redirects, quotes and substitutions", () => {
    const p = parseCommand(`FOO=1 npm run build > "out log.txt" 2>&1 && echo 'a;b' | tee x; ls $(pwd)`);
    expect(p.segments.map((s) => s.argv)).toEqual([
      ["FOO=1", "npm", "run", "build"],
      ["echo", "a;b"],
      ["tee", "x"],
      ["ls", "$SUB"],
    ]);
    expect(p.segments[0].redirects).toEqual([{ op: ">", target: "out log.txt" }]);
    expect(p.subs).toEqual(["pwd"]);
  });

  it("treats heredoc bodies as stdin, not commands", () => {
    const p = parseCommand("cat <<EOF\nrm -rf / > x\nEOF\necho done");
    expect(p.segments.map((s) => s.argv[0])).toEqual(["cat", "echo"]);
  });
});

describe("read-only mode", () => {
  it("allows read commands", () => {
    for (const c of [
      "ls -la",
      "cat package.json | grep name",
      "git status && git log --oneline -5 && git diff HEAD~1",
      "rg foo src 2>/dev/null",
      "find . -name '*.ts' | head",
      "sed -n 1,20p README.md",
      "node --version",
      "git branch",
      "curl -s https://example.org | jq .",
      "bash -c 'ls; wc -l *.ts'",
      "npm ls --depth=0",
      "cd src && ls",
    ]) ok("read-only", c);
  });

  it("asks for anything that may change files", () => {
    ask("read-only", "echo hi > a.txt", /redirect/);
    ask("read-only", "touch x");
    ask("read-only", "find . -delete");
    ask("read-only", "sed -i 's/a/b/' x");
    ask("read-only", "npm install");
    ask("read-only", "git commit -m x");
    ask("read-only", "git branch -D old");
    ask("read-only", "node script.js");
    ask("read-only", "curl -o file https://example.org");
    ask("read-only", "ls $(rm -rf build)");
    ask("read-only", "bash -c 'touch x'");
    ask("read-only", "echo 'unterminated", /tidak bisa diperiksa/);
  });
});

describe("workspace-write mode", () => {
  it("allows changes inside the workspace and temp", () => {
    for (const c of [
      "echo hi > a.txt",
      "mkdir -p build && cp a.txt build/",
      "npm install && npm run build > out.log 2>&1",
      "cd src && touch a.ts",
      "echo x > /tmp/scratch.txt",
      `rm -rf ${WS}/dist`,
      "git checkout -b feature && git commit -am wip",
      "python script.py",
      "cd /etc && cat hosts",
    ]) ok("workspace-write", c);
  });

  it("asks when writes leave the workspace", () => {
    ask("workspace-write", "echo hi > /etc/x", /\/etc\/x/);
    ask("workspace-write", "echo hi >> ~/.bashrc", /\/home\/u\/\.bashrc/);
    ask("workspace-write", "cp a ../other/b", /\/home\/u\/other\/b/);
    ask("workspace-write", "rm -rf ../sibling");
    ask("workspace-write", "cd /etc && touch x", /\/etc/);
    ask("workspace-write", "cd .. && npm test");
    ask("workspace-write", "sed -i s/a/b/ /etc/hosts");
    ask("workspace-write", "git clone https://example.org/r.git ../r");
    ask("workspace-write", "git -C /home/u/other commit -m x");
    ask("workspace-write", "touch $SOMEWHERE", /tidak bisa dipastikan/);
    ask("workspace-write", "find / -name x -delete");
    ask("workspace-write", "dd if=/dev/zero of=/dev/sda");
  });

  it("asks for system and global changes", () => {
    ask("workspace-write", "sudo ls", /sudo/);
    ask("workspace-write", "npm i -g pnpm", /global/);
    ask("workspace-write", "apt-get install -y jq", /paket/);
    ask("workspace-write", "git config --global user.name x");
    ask("workspace-write", "systemctl restart nginx");
  });
});

describe("full access mode", () => {
  it("has no path policy", () => {
    ok("danger-full-access", "rm -rf ~/scratch");
    ok("danger-full-access", "sudo apt install jq");
  });
});

describe("shell tool + access mode", () => {
  let dir = "";
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    dir = "";
  });

  it("runs workspace writes, and asks once for writes outside the workspace", async () => {
    // not under os.tmpdir(): temp is writable in workspace-write mode
    dir = await mkdtemp(path.join(process.cwd(), ".raffia-access-"));
    const ws = path.join(dir, "ws");
    const outsideFile = path.join(dir, "outside.txt");
    await runShell(`mkdir -p ws`, { mode: "danger-full-access", workspaceDir: dir });

    const inside = await runShell("echo inside > note.txt", { mode: "workspace-write", workspaceDir: ws });
    expect(inside.output).not.toMatch(/ditolak/);
    expect(await readFile(path.join(ws, "note.txt"), "utf8")).toBe("inside\n");

    const prompts: string[] = [];
    const denied = await runShell(`echo out > ${outsideFile}`, {
      mode: "workspace-write",
      workspaceDir: ws,
      confirm: async (_t, _a, _args, reason) => {
        prompts.push(reason ?? "");
        return false;
      },
    });
    expect(prompts[0]).toMatch(/Mode Workspace: .*Izinkan sekali/s);
    expect(denied.output).toMatch(/ditolak pengguna/);
    expect(existsSync(outsideFile)).toBe(false);

    const approved = await runShell(`echo out > ${outsideFile}`, {
      mode: "workspace-write",
      workspaceDir: ws,
      confirm: async () => true,
    });
    expect(approved.output).not.toMatch(/ditolak/);
    expect(await readFile(outsideFile, "utf8")).toBe("out\n");
  });

  it("read-only mode lets reads run without asking", async () => {
    let asked = 0;
    const r = await runShell("echo raffia-read", { mode: "read-only", confirm: async () => (asked++, false) });
    expect(asked).toBe(0);
    expect(r.output).toContain("raffia-read");
  });
});
