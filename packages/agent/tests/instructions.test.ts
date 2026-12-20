import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { MAX_FILE_CHARS, MAX_TOTAL_CHARS, loadProjectInstructions } from "../src/instructions.js";

const dir = () => fs.mkdtempSync(path.join(os.tmpdir(), "raffia-instr-"));

describe("project instructions (AGENTS.md, CLAUDE.md, …)", () => {
  it("nothing when the workspace has none", () => {
    expect(loadProjectInstructions(dir())).toEqual({ files: [], prompt: "" });
    expect(loadProjectInstructions(path.join(os.tmpdir(), "does-not-exist-raffia"))).toEqual({ files: [], prompt: "" });
  });

  it("reads AGENTS.md, CLAUDE.md and .claude/CLAUDE.md in order, skipping copies and pointers", () => {
    const d = dir();
    fs.writeFileSync(path.join(d, "AGENTS.md"), "\uFEFF# Rules\nRun `npm test` before committing.\n");
    fs.writeFileSync(path.join(d, "CLAUDE.md"), "@AGENTS.md\n");
    fs.mkdirSync(path.join(d, ".claude"));
    fs.writeFileSync(path.join(d, ".claude", "CLAUDE.md"), "Use tabs.");
    fs.writeFileSync(path.join(d, "GEMINI.md"), "# Rules\n Run `npm test` before committing.");
    fs.writeFileSync(path.join(d, "RAFFIA.md"), "   \n");
    const r = loadProjectInstructions(d);
    expect(r.files).toEqual(["AGENTS.md", ".claude/CLAUDE.md"]);
    expect(r.prompt).toContain('<file path="AGENTS.md">\n# Rules\nRun `npm test` before committing.\n</file>');
    expect(r.prompt).toContain("Use tabs.");
    expect(r.prompt).toMatch(/^Project instructions/);
  });

  it("picks up edits for the next reply", () => {
    const d = dir();
    const f = path.join(d, "AGENTS.md");
    fs.writeFileSync(f, "one");
    expect(loadProjectInstructions(d).prompt).toContain("one");
    fs.writeFileSync(f, "two two");
    expect(loadProjectInstructions(d).prompt).toContain("two two");
    fs.rmSync(f);
    expect(loadProjectInstructions(d).files).toEqual([]);
  });

  it("caps a huge file and the total, and says where it was cut", () => {
    const d = dir();
    fs.writeFileSync(path.join(d, "AGENTS.md"), "a".repeat(MAX_FILE_CHARS * 3));
    fs.writeFileSync(path.join(d, "CLAUDE.md"), "b".repeat(MAX_FILE_CHARS * 3));
    fs.writeFileSync(path.join(d, "GEMINI.md"), "c".repeat(100));
    const r = loadProjectInstructions(d);
    expect(r.files).toEqual(["AGENTS.md", "CLAUDE.md"]);
    expect(r.prompt).toMatch(/AGENTS\.md cut here/);
    expect(r.prompt.length).toBeLessThan(MAX_TOTAL_CHARS + 2_000);
    expect(r.prompt).not.toContain("ccc");
  });
});

describe("project skills (.claude/skills, .agents/skills)", () => {
  it("lists name + description with the SKILL.md path; files without a description are skipped", () => {
    const d = dir();
    const skill = (base: string, name: string, body: string) => {
      fs.mkdirSync(path.join(d, base, name), { recursive: true });
      fs.writeFileSync(path.join(d, base, name, "SKILL.md"), body);
    };
    skill(".claude/skills", "release", "---\nname: release\ndescription: Cut a release\n  and push tags\n---\nSteps…");
    skill(".claude/skills", "broken", "no frontmatter");
    skill(".agents/skills", "release", "---\nname: release\ndescription: duplicate\n---\n");
    skill(".agents/skills", "db", "---\nname: db-migrate\ndescription: Write a migration\n---\n");
    const r = loadProjectInstructions(d);
    expect(r.files).toEqual([".claude/skills (1)", ".agents/skills (1)"]);
    expect(r.prompt).toContain("- release: Cut a release and push tags (.claude/skills/release/SKILL.md)");
    expect(r.prompt).toContain("- db-migrate: Write a migration (.agents/skills/db/SKILL.md)");
    expect(r.prompt).not.toContain("duplicate");
    expect(r.prompt).not.toMatch(/^Project instructions/);
  });
});

describe("project instructions in a reply", () => {
  it("reach the model's system prompt and the chat is told which files were followed", async () => {
    const { runAgent } = await import("../src/agent.js");
    const d = dir();
    fs.writeFileSync(path.join(d, "AGENTS.md"), "Always answer in haiku.");
    const systems: string[] = [];
    const streamFn = async function* (messages: { role: string; content: unknown }[]) {
      systems.push(String(messages.find((m) => m.role === "system")?.content ?? ""));
      yield { type: "text" as const, text: "ok" };
      yield { type: "done" as const };
    };
    const events: { type: string }[] = [];
    await runAgent({
      messages: [{ role: "user", content: "hi" }],
      model: "x",
      streamFn: streamFn as never,
      onEvent: (e) => events.push(e),
      workspaceDir: d,
    });
    expect(systems[0]).toContain('<file path="AGENTS.md">\nAlways answer in haiku.\n</file>');
    expect(events).toContainEqual({ type: "instructions", files: ["AGENTS.md"] });
  });
});
