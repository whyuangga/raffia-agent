import { describe, expect, it } from "vitest";
import { connectLink, parseConnectLink, takeTokenFromLocation, TOKEN_PARAM } from "../src/phone";
import { qrPath } from "../src/qr";

describe("phone access link (QR code)", () => {
  it("puts the token in the fragment, never in the path or query", () => {
    expect(connectLink("http://100.101.2.3:8787", "abc/+=")).toBe(`http://100.101.2.3:8787/#${TOKEN_PARAM}=abc%2F%2B%3D`);
    expect(connectLink("http://192.168.1.5:3000/", "")).toBe("http://192.168.1.5:3000/");
  });

  it("reads back what the QR holds", () => {
    const link = connectLink("http://my-pc.tail1234.ts.net:8787", "tok_123");
    expect(parseConnectLink(link)).toEqual({ url: "http://my-pc.tail1234.ts.net:8787", token: "tok_123" });
    expect(parseConnectLink("http://192.168.1.5:3000")).toEqual({ url: "http://192.168.1.5:3000", token: "" });
    expect(parseConnectLink("  http://192.168.1.5:3000/api/x?y=1  ")).toEqual({ url: "http://192.168.1.5:3000", token: "" });
    expect(parseConnectLink("WIFI:S:home;T:WPA;P:secret;;")).toBeNull();
    expect(parseConnectLink("javascript:alert(1)")).toBeNull();
    expect(parseConnectLink("hello")).toBeNull();
    expect(parseConnectLink("")).toBeNull();
  });

  it("takes the token from the address bar of a phone browser and removes it", () => {
    let saved = "";
    let replaced = "";
    const loc = { hash: `#${TOKEN_PARAM}=tok%20x`, pathname: "/", search: "" } as Location;
    const hist = { state: null, replaceState: (_s: unknown, _t: string, url: string) => (replaced = url) } as unknown as History;
    expect(takeTokenFromLocation((tk) => (saved = tk), loc, hist)).toBe(true);
    expect(saved).toBe("tok x");
    expect(replaced).toBe("/");

    const other = { hash: "#/s/abc", pathname: "/", search: "" } as Location;
    expect(takeTokenFromLocation(() => (saved = "nope"), other, hist)).toBe(false);
    expect(saved).toBe("tok x");
  });

  it("camera scans ignore QR codes that are not from Raffia", () => {
    expect(parseConnectLink("https://example.com/menu", { strict: true })).toBeNull();
    expect(parseConnectLink("http://192.168.1.5:3000/", { strict: true })).toEqual({ url: "http://192.168.1.5:3000", token: "" });
    expect(parseConnectLink("http://my-pc.ts.net/#raffia-token=t1", { strict: true })).toEqual({ url: "http://my-pc.ts.net", token: "t1" });
    // a pasted link stays lenient
    expect(parseConnectLink("https://raffia.example.com")).toEqual({ url: "https://raffia.example.com", token: "" });
  });

  it("draws a scannable-size QR for a typical link", () => {
    const { size, d } = qrPath(connectLink("http://100.101.2.3:8787", "a".repeat(43)));
    expect(size).toBeGreaterThanOrEqual(29 + 8);
    expect(size).toBeLessThanOrEqual(57 + 8);
    expect(d.startsWith("M")).toBe(true);
  });
});
