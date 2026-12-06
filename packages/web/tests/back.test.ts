import { afterEach, describe, expect, it } from "vitest";
import { backStep, closeTopLayer, EXIT_WINDOW_MS, openLayerCount, pushBackLayer } from "../src/back";
import { setLangPref, t } from "../src/i18n";

const removers: (() => void)[] = [];
/** A layer that takes itself off the list when it closes (like a component unmounting its hook) */
function open(name: string, log: string[]) {
  const remove: () => void = pushBackLayer(() => {
    log.push(name);
    remove();
  });
  removers.push(remove);
}

afterEach(() => {
  while (removers.length) removers.pop()?.();
});

describe("Back on the phone", () => {
  it("closes the newest layer first, one per Back", () => {
    const log: string[] = [];
    open("sidebar", log);
    open("settings", log);
    open("menu", log);
    expect(openLayerCount()).toBe(3);
    expect(closeTopLayer()).toBe(true);
    expect(closeTopLayer()).toBe(true);
    expect(log).toEqual(["menu", "settings"]);
    expect(openLayerCount()).toBe(1);
  });

  it("a layer closed some other way (✕, Esc) leaves the list", () => {
    const log: string[] = [];
    open("settings", log);
    const offSearch = pushBackLayer(() => log.push("search"));
    offSearch();
    expect(closeTopLayer()).toBe(true);
    expect(log).toEqual(["settings"]);
  });

  it("with nothing open: first Back hints, a second within 2 s exits, a late one hints again", () => {
    expect(openLayerCount()).toBe(0);
    expect(backStep(10_000, 0)).toBe("hint");
    expect(backStep(10_000 + EXIT_WINDOW_MS - 1, 10_000)).toBe("exit");
    expect(backStep(10_000 + EXIT_WINDOW_MS + 1, 10_000)).toBe("hint");
  });

  it("an open layer always wins over exiting", () => {
    const log: string[] = [];
    open("btw", log);
    expect(backStep(10_500, 10_000)).toBe("closed");
    expect(log).toEqual(["btw"]);
    expect(backStep(10_600, 10_000)).toBe("exit");
  });

  it("the hint is bilingual", () => {
    setLangPref("en");
    expect(t("Tekan kembali sekali lagi untuk keluar")).toBe("Press back again to exit");
    setLangPref("id");
    expect(t("Tekan kembali sekali lagi untuk keluar")).toBe("Tekan kembali sekali lagi untuk keluar");
  });
});
