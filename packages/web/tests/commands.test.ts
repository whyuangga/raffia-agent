import { describe, expect, it } from "vitest";
import {
  COMMAND_ORDER,
  commandName,
  exactCommand,
  insertMention,
  matchCommands,
  mentionAt,
  slashQuery,
  splitMentions,
  splitPath,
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
    expect(matchCommands("r", COMMAND_ORDER)).toEqual(["plan", "compact"]);
    expect(matchCommands("co", COMMAND_ORDER)).toEqual(["compact", "continue"]);
    expect(matchCommands("ringkas", ["new"])).toEqual([]);
    expect(commandName("compact", "id")).toBe("/ringkas");
    expect(commandName("compact", "en")).toBe("/compact");
  });

  it("recognises a command typed in full", () => {
    expect(exactCommand("/baru", COMMAND_ORDER)).toBe("new");
    expect(exactCommand(" /NEW ", COMMAND_ORDER)).toBe("new");
    expect(exactCommand("/ringkas", ["new"])).toBeNull();
    expect(exactCommand("/ba", COMMAND_ORDER)).toBeNull();
    expect(exactCommand("/", COMMAND_ORDER)).toBeNull();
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
