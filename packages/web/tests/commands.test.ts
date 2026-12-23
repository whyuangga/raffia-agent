import { describe, expect, it } from "vitest";
import {
  COMMAND_ORDER,
  commandName,
  dropMention,
  exactCommand,
  insertMention,
  matchCommands,
  mentionAt,
  slashQuery,
  splitMentions,
  splitPath,
  TEXT_COMMANDS,
  textCommand,
} from "../src/commands";

describe("slash commands", () => {
  it("only reacts while the whole input is a command", () => {
    expect(slashQuery("/")).toBe("");
    expect(slashQuery("/Ri")).toBe("ri");
    expect(slashQuery("/ringkas dong")).toBeNull();
    expect(slashQuery("halo /baru")).toBeNull();
  });

  it("matches names in both languages and keeps the menu order", () => {
    expect(matchCommands("", COMMAND_ORDER)).toEqual(COMMAND_ORDER);
    expect(matchCommands("r", COMMAND_ORDER)).toEqual(["plan", "review", "compact"]);
    expect(matchCommands("pe", COMMAND_ORDER)).toEqual(["review", "settings"]);
    expect(matchCommands("co", COMMAND_ORDER)).toEqual(["compact", "continue"]);
    expect(matchCommands("ringkas", ["new"])).toEqual([]);
    expect(commandName("compact", "id")).toBe("/ringkas");
    expect(commandName("compact", "en")).toBe("/compact");
    expect(commandName("review", "id")).toBe("/periksa");
    expect(commandName("review", "en")).toBe("/review");
    expect(exactCommand("/periksa", COMMAND_ORDER)).toBe("review");
    expect(exactCommand("/REVIEW", COMMAND_ORDER)).toBe("review");
  });

  it("recognises a command typed in full", () => {
    expect(exactCommand("/baru", COMMAND_ORDER)).toBe("new");
    expect(exactCommand(" /NEW ", COMMAND_ORDER)).toBe("new");
    expect(exactCommand("/ringkas", ["new"])).toBeNull();
    expect(exactCommand("/ba", COMMAND_ORDER)).toBeNull();
    expect(exactCommand("/", COMMAND_ORDER)).toBeNull();
  });

  it("/btw takes the text after it (the same name in both languages)", () => {
    expect(TEXT_COMMANDS.has("btw")).toBe(true);
    expect(commandName("btw", "id")).toBe("/btw");
    expect(commandName("btw", "en")).toBe("/btw");
    expect(matchCommands("b", COMMAND_ORDER)).toEqual(["new", "btw"]);
    expect(textCommand("/btw kenapa error tadi?", COMMAND_ORDER)).toEqual({ id: "btw", text: "kenapa error tadi?" });
    expect(textCommand(" /BTW  baris satu\nbaris dua ", COMMAND_ORDER)).toEqual({ id: "btw", text: "baris satu\nbaris dua" });
    expect(textCommand("/btw", COMMAND_ORDER)).toEqual({ id: "btw", text: "" });
    expect(textCommand("/btw   ", COMMAND_ORDER)).toEqual({ id: "btw", text: "" });
    // Not /btw: other commands, a longer word, text before it, or /btw not available (no session yet)
    expect(textCommand("/baru", COMMAND_ORDER)).toBeNull();
    expect(textCommand("/btwx halo", COMMAND_ORDER)).toBeNull();
    expect(textCommand("halo /btw apa", COMMAND_ORDER)).toBeNull();
    expect(textCommand("/btw apa", ["new", "plan", "settings"])).toBeNull();
  });

  it("/goal takes the goal after it (the same name in both languages)", () => {
    expect(TEXT_COMMANDS.has("goal")).toBe(true);
    expect(commandName("goal", "id")).toBe("/goal");
    expect(commandName("goal", "en")).toBe("/goal");
    expect(COMMAND_ORDER).toContain("goal");
    expect(matchCommands("go", COMMAND_ORDER)).toEqual(["goal"]);
    expect(exactCommand("/goal", COMMAND_ORDER)).toBe("goal");
    expect(textCommand("/goal semua tes hijau", COMMAND_ORDER)).toEqual({ id: "goal", text: "semua tes hijau" });
    expect(textCommand("/GOAL  tambah tombol simpan --tes ", COMMAND_ORDER)).toEqual({ id: "goal", text: "tambah tombol simpan --tes" });
    expect(textCommand("/goal", COMMAND_ORDER)).toEqual({ id: "goal", text: "" });
    // Not /goal: other commands, a longer word, or the command not available
    expect(textCommand("/baru", COMMAND_ORDER)).toBeNull();
    expect(textCommand("/goalx halo", COMMAND_ORDER)).toBeNull();
    expect(textCommand("halo /goal x", COMMAND_ORDER)).toBeNull();
    expect(textCommand("/goal x", ["new", "plan", "btw"])).toBeNull();
  });
});

describe("@ mentions", () => {
  it("finds the @word at the caret", () => {
    expect(mentionAt("cek @src/a", 10)).toEqual({ start: 4, query: "src/a" });
    expect(mentionAt("@", 1)).toEqual({ start: 0, query: "" });
    expect(mentionAt("baris\n@rea", 10)).toEqual({ start: 6, query: "rea" });
    expect(mentionAt("budi@mail", 9)).toBeNull();
    expect(mentionAt("cek @a.txt lalu", 15)).toBeNull();
  });

  it("inserts the picked path, quoting paths with spaces", () => {
    expect(insertMention("cek @sr", 4, 7, "src/app.ts")).toEqual({ text: "cek @src/app.ts ", caret: 16 });
    expect(insertMention("@ca lalu ringkas", 0, 3, "catatan rapat.md")).toEqual({ text: '@"catatan rapat.md" lalu ringkas', caret: 20 });
    // The caret in the middle of the word: the whole word is replaced
    expect(insertMention("cek @srxx ya", 4, 7, "src/")).toEqual({ text: "cek @src/ ya", caret: 10 });
  });

  it("splits a message into text and mention chips", () => {
    expect(splitMentions("ringkas @a.txt dan @\"b c.md\".")).toEqual([
      { text: "ringkas " },
      { text: "@a.txt", mention: "a.txt" },
      { text: " dan " },
      { text: '@"b c.md"', mention: "b c.md" },
      { text: "." },
    ]);
    expect(splitMentions("lihat @docs/, ya")).toEqual([{ text: "lihat " }, { text: "@docs/", mention: "docs/" }, { text: ", ya" }]);
    expect(splitMentions("email budi@mail.com")).toEqual([{ text: "email budi@mail.com" }]);
  });

  it("splits paths for the picker rows", () => {
    expect(splitPath("src/app/main.ts")).toEqual({ name: "main.ts", dir: "src/app" });
    expect(splitPath("docs/")).toEqual({ name: "docs/", dir: "" });
    expect(splitPath("a/b/")).toEqual({ name: "b/", dir: "a" });
  });
});

describe("dropping a file into the chat box", () => {
  it("puts the @mention at the caret as its own word", () => {
    expect(dropMention("", 0, 0, "src/app.ts")).toEqual({ text: "@src/app.ts ", caret: 12 });
    // after a word: a space goes in front
    expect(dropMention("hapus", 5, 5, "a.txt")).toEqual({ text: "hapus @a.txt ", caret: 13 });
    // in the middle of a sentence, next to existing spaces
    const r = dropMention("edit  lalu simpan", 5, 5, "b.md");
    expect(r.text).toBe("edit @b.md lalu simpan");
    expect(r.text.slice(r.caret)).toBe("lalu simpan");
    // a selection is replaced
    expect(dropMention("ubah FILE ini", 5, 9, "c.ts").text).toBe("ubah @c.ts ini");
    // spaces in the path: quoted, and it reads back as one mention
    const q = dropMention("lihat", 5, 5, "Laporan Mei/data akhir.xlsx");
    expect(q.text).toBe('lihat @"Laporan Mei/data akhir.xlsx" ');
    expect(splitMentions(q.text).filter((p) => p.mention).map((p) => p.mention)).toEqual(["Laporan Mei/data akhir.xlsx"]);
    // out-of-range caret is clamped
    expect(dropMention("hai", 99, 99, "d/").text).toBe("hai @d/ ");
  });
});
