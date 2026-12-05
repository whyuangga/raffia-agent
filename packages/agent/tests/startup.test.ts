/** Faster start-up: plugins (the browser tool) load just after the server starts; a chat sent earlier waits for them. */
import { afterEach, describe, expect, it } from "vitest";
import type { AddressInfo } from "node:net";
import { createRaffiaDb } from "../src/db.js";
import { createServer } from "../src/server.js";
import { config } from "../src/config.js";
import type { StreamChatFn } from "../src/llm.js";
import type { PluginManager } from "../src/plugins.js";

const prev = process.env.RAFFIA_STARTUP_DEFER_MS;
afterEach(() => {
  if (prev === undefined) delete process.env.RAFFIA_STARTUP_DEFER_MS;
  else process.env.RAFFIA_STARTUP_DEFER_MS = prev;
});

/** Just enough of a PluginManager for createServer: counts loadAll and finishes it when told. */
function fakePlugins() {
  const calls: string[] = [];
  let finish!: () => void;
  const done = new Promise<void>((r) => (finish = r));
  const pm = {
    loadAll: async () => {
      calls.push("loadAll");
      await done;
      calls.push("loaded");
    },
  } as unknown as PluginManager;
  return { pm, calls, finish };
}

describe("start-up order", () => {
  it("reads RAFFIA_STARTUP_DEFER_MS (0 in tests, capped at 30 s)", () => {
    delete process.env.RAFFIA_STARTUP_DEFER_MS;
    expect(config.startupDeferMs).toBe(0);
    process.env.RAFFIA_STARTUP_DEFER_MS = "2500";
    expect(config.startupDeferMs).toBe(2500);
    process.env.RAFFIA_STARTUP_DEFER_MS = "999999";
    expect(config.startupDeferMs).toBe(30_000);
  });

  it("does not load plugins while the first screen is served, but a chat waits for them", async () => {
    process.env.RAFFIA_STARTUP_DEFER_MS = "30000";
    const { pm, calls, finish } = fakePlugins();
    const order: string[] = [];
    const stream: StreamChatFn = async function* () {
      order.push(`model sees plugins: ${calls.includes("loaded")}`);
      yield { type: "text", text: "Siap" };
      yield { type: "done", text: "Siap" };
    };
    const store = createRaffiaDb(":memory:");
    const server = createServer({ store, streamFn: stream, plugins: pm, mcp: null, scheduler: null, backup: null }).listen(0);
    const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    try {
      expect((await fetch(`${base}/api/conversations`)).status).toBe(200);
      expect(calls).toEqual([]); // still deferred
      const chat = fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Halo", model: "x/y" }),
      }).then((r) => r.text());
      await new Promise((r) => setTimeout(r, 150));
      expect(calls).toEqual(["loadAll"]); // the chat started the loading and waits
      expect(order).toEqual([]);
      finish();
      expect(await chat).toContain("Siap");
      expect(order).toEqual(["model sees plugins: true"]);
      // A second chat does not load again
      await fetch(`${base}/api/chat`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ message: "Lagi", model: "x/y" }),
      }).then((r) => r.text());
      expect(calls).toEqual(["loadAll", "loaded"]);
    } finally {
      server.close();
      store.close();
    }
  });
});
