import { describe, expect, it } from "vitest";
import { BRAND_ICONS } from "../src/brandIcons";
import { brandIconFor, glyphColor } from "../src/mcpBrand";

const title = (h: Parameters<typeof brandIconFor>[0]) => brandIconFor(h)?.title ?? null;

describe("MCP brand icons", () => {
  it("has valid 24x24 paths", () => {
    for (const [slug, icon] of Object.entries(BRAND_ICONS)) {
      expect(icon.path, slug).toMatch(/^[Mm][\d.-]/);
      expect(icon.hex, slug).toMatch(/^[0-9A-F]{6}$/);
    }
  });

  it("maps every catalog preset to a brand glyph", () => {
    expect(title({ catalogId: "framer" })).toBe("Framer");
    expect(title({ catalogId: "figma-desktop", url: "http://127.0.0.1:3845/mcp" })).toBe("Figma");
    expect(title({ catalogId: "github" })).toBe("GitHub");
    expect(title({ catalogId: "chrome-devtools" })).toBe("Google Chrome");
    expect(title({ catalogId: "filesystem" })).toBe("Model Context Protocol");
    expect(title({ catalogId: "webflow" })).toBe("Webflow");
    expect(title({ catalogId: "atlassian" })).toBe("Atlassian");
    expect(title({ catalogId: "neon" })).toBe("Neon");
    expect(title({ catalogId: "firebase" })).toBe("Firebase");
    expect(title({ catalogId: "unknown-preset", url: "https://mcp.notion.com/mcp" })).toBe("Notion");
  });

  it("recognises imported / registry servers by domain, namespace or npm scope", () => {
    expect(title({ url: "https://mcp.notion.com/mcp" })).toBe("Notion");
    expect(title({ url: "https://api.githubcopilot.com/mcp/" })).toBe("GitHub");
    expect(title({ url: "https://hf.co/mcp" })).toBe("Hugging Face");
    expect(title({ registryId: "com.stripe/mcp" })).toBe("Stripe");
    expect(title({ registryId: "io.github.github/github-mcp-server" })).toBe("GitHub");
    expect(title({ registryId: "io.github.upstash/context7" })).toBe("Upstash");
    expect(title({ args: ["-y", "@supabase/mcp-server-supabase@latest"] })).toBe("Supabase");
    expect(title({ name: "Linear MCP" })).toBe("Linear");
  });

  it("does not guess from sub-domains, local addresses or loose words", () => {
    expect(title({ url: "https://notion.example.com/mcp" })).toBeNull();
    expect(title({ url: "http://127.0.0.1:4100/mcp", name: "Notes demo" })).toBeNull();
    expect(title({ name: "pdf render tools" })).toBeNull();
    expect(title({ registryId: "io.github.someone/notion-helper" })).toBeNull();
  });

  it("picks a readable glyph colour", () => {
    expect(glyphColor("#FFD21E")).toBe("#111");
    expect(glyphColor("#0055FF")).toBe("#fff");
    expect(glyphColor("#191919")).toBe("#fff");
    expect(glyphColor("hsl(120 45% 45%)")).toBe("#fff");
  });
});
