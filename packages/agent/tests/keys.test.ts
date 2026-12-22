/** Several API keys per provider (plan item 32): rotation on the SAME model, never another model. */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { keyOrder, keyProblem, resetKeyPool, restKey } from "../src/key_pool.js";
import { streamChat, type StreamYield } from "../src/llm.js";
import { createRaffiaDb, type RaffiaStore } from "../src/db.js";
import { addProviderKey, createProvider, endpointOf, listProviders, MAIN_KEY_ID, ProviderInputError, removeProviderKey, resolveProvider } from "../src/providers.js";
import { keepSecrets, stripSecrets, type BackupData } from "../src/backup.js";
import { MAX_PROVIDER_KEYS } from "@raffia/shared";

const closers: (() => void)[] = [];
afterEach(() => {
  while (closers.length) closers.pop()!();
  resetKeyPool();
});

const K = (n: number) => ({ id: `k${n}`, label: `Key ${n}`, key: `sk-${n}` });

describe("key order", () => {
  it("order: the first resting-free key; a resting key goes to the back", () => {
    const keys = [K(1), K(2), K(3)];
    expect(keyOrder("p", keys, "order").map((k) => k.id)).toEqual(["k1", "k2", "k3"]);
    restKey("p", "sk-1", { status: 429 }, Date.now());
    expect(keyOrder("p", keys, "order").map((k) => k.id)).toEqual(["k2", "k3", "k1"]);
  });

  it("round: the start moves one key per call", () => {
    const keys = [K(1), K(2), K(3)];
    expect(keyOrder("r", keys, "round")[0].id).toBe("k1");
    expect(keyOrder("r", keys, "round")[0].id).toBe("k2");
    expect(keyOrder("r", keys, "round")[0].id).toBe("k3");
    expect(keyOrder("r", keys, "round")[0].id).toBe("k1");
  });

  it("all resting: the one free soonest comes first; a refused key rests longer than a limited one", () => {
    const keys = [K(1), K(2)];
    const now = Date.now();
    restKey("q", "sk-1", { status: 401 }, now);
    restKey("q", "sk-2", { status: 429 }, now);
    expect(keyOrder("q", keys, "order", now + 1000).map((k) => k.id)).toEqual(["k2", "k1"]);
    expect(keyOrder("q", keys, "order", now + 2 * 60_000).map((k) => k.id)).toEqual(["k2", "k1"]); // k2 free again, k1 still resting
  });

  it("which failures another key may not have", () => {
    for (const status of [429, 401, 402, 403]) expect(keyProblem({ status })).toBe(true);
    expect(keyProblem({ status: 400 })).toBe(false);
    expect(keyProblem({ status: 500 })).toBe(false);
    expect(keyProblem(new Error("Rate limit reached for requests"))).toBe(true);
    expect(keyProblem(new Error("Insufficient balance"))).toBe(true);
    expect(keyProblem(new Error("context length exceeded"))).toBe(false);
  });
});

describe("provider keys in the database", () => {
  let store: RaffiaStore;
  beforeEach(() => (store = createRaffiaDb(":memory:")));
  afterEach(() => store.close());

  it("add, name, resolve and remove keys; the endpoint carries every key only when there are several", () => {
    const p = createProvider(store, { name: "OR", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-main", kind: "custom", models: ["m"] });
    expect(endpointOf(resolveProvider(store, p.id)).keys).toBeUndefined();
    expect(addProviderKey(store, p.id, "sk-two", "Akun kantor")).toBe("Akun kantor");
    expect(addProviderKey(store, p.id, "sk-three")).toBe("Key 3");
    expect(() => addProviderKey(store, p.id, "sk-two")).toThrow(ProviderInputError);
    expect(() => addProviderKey(store, p.id, "  ")).toThrow(ProviderInputError);
    const r = resolveProvider(store, p.id);
    expect(r.keys.map((k) => k.label)).toEqual(["Key 1", "Akun kantor", "Key 3"]);
    expect(r.apiKey).toBe("sk-main");
    const ep = endpointOf(r);
    expect(ep.keys).toHaveLength(3);
    expect(ep.poolId).toBe(p.id);
    // The public info never has the keys themselves
    const info = listProviders(store).find((x) => x.id === p.id)!;
    expect(JSON.stringify(info)).not.toContain("sk-two");
    expect(info.extraKeys).toHaveLength(2);
    // Removing the main key moves the next one up
    expect(removeProviderKey(store, p.id, MAIN_KEY_ID)).toBe("Key 1");
    expect(resolveProvider(store, p.id).apiKey).toBe("sk-two");
    expect(removeProviderKey(store, p.id, "nope")).toBeUndefined();
  });

  it("at most MAX_PROVIDER_KEYS keys", () => {
    const p = createProvider(store, { name: "X", baseUrl: "https://x.test/v1", apiKey: "sk-0", kind: "custom", models: [] });
    for (let i = 1; i < MAX_PROVIDER_KEYS; i++) addProviderKey(store, p.id, `sk-${i}`);
    expect(() => addProviderKey(store, p.id, "sk-extra")).toThrow(/Paling banyak/);
  });

  it("a provider without a main key: the first added key becomes the main key", () => {
    const p = createProvider(store, { name: "Y", baseUrl: "https://y.test/v1", apiKey: "", kind: "custom", models: [] });
    addProviderKey(store, p.id, "sk-first");
    expect(resolveProvider(store, p.id).keys).toEqual([{ id: MAIN_KEY_ID, label: "Key 1", key: "sk-first" }]);
  });
});

/** A provider that refuses some keys with 429 */
async function provider(limited: Set<string>) {
  const seen: string[] = [];
  const server = http.createServer((req, res) => {
    const key = String(req.headers.authorization ?? "").replace(/^Bearer /, "");
    seen.push(key);
    req.resume();
    req.on("end", () => {
      if (limited.has(key)) {
        res.writeHead(429, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "Rate limit reached" } }));
        return;
      }
      res.writeHead(200, { "Content-Type": "text/event-stream" });
      res.write(`data: ${JSON.stringify({ id: "1", object: "chat.completion.chunk", choices: [{ index: 0, delta: { role: "assistant", content: `pakai ${key}` }, finish_reason: "stop" }] })}\n\n`);
      res.end("data: [DONE]\n\n");
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  closers.push(() => server.close());
  return { baseUrl: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`, seen };
}

async function collect(gen: AsyncGenerator<StreamYield>) {
  const out: StreamYield[] = [];
  for await (const y of gen) out.push(y);
  return out;
}

describe("streamChat with several keys", () => {
  it("a limited key: the next key answers on the same model, with a notice naming it", async () => {
    const p = await provider(new Set(["sk-1"]));
    const out = await collect(
      streamChat([{ role: "user", content: "hai" }], [], "m", undefined, { baseUrl: p.baseUrl, apiKey: "sk-1", keys: [K(1), K(2)], keyMode: "order", poolId: "t1" })
    );
    expect(p.seen).toEqual(["sk-1", "sk-2"]); // no retry on the limited key when another one waits
    expect(out).toContainEqual({ type: "notice", notice: "key_switched", label: "Key 2" });
    expect(out.find((y) => y.type === "done")?.text).toBe("pakai sk-2");
    // The limited key rests: the next call starts with key 2
    await collect(streamChat([{ role: "user", content: "lagi" }], [], "m", undefined, { baseUrl: p.baseUrl, apiKey: "sk-1", keys: [K(1), K(2)], keyMode: "order", poolId: "t1" }));
    expect(p.seen.slice(2)).toEqual(["sk-2"]);
  });

  it("every key limited: the last error comes through", async () => {
    const p = await provider(new Set(["sk-1", "sk-2"]));
    await expect(
      collect(streamChat([{ role: "user", content: "hai" }], [], "m", undefined, { baseUrl: p.baseUrl, apiKey: "sk-1", keys: [K(1), K(2)], keyMode: "order", poolId: "t2" }))
    ).rejects.toThrow(/429|Rate limit/);
  }, 30_000);

  it("unencrypted backups strip extra_keys too, and keepSecrets restores them on the same endpoint", () => {
    const store: RaffiaStore = createRaffiaDb(":memory:");
    closers.push(() => store.close());
    const p = createProvider(store, { name: "OR", baseUrl: "https://openrouter.ai/api/v1", apiKey: "sk-main-secret" });
    addProviderKey(store, p.id, "sk-extra-secret-1", "Kantor");
    addProviderKey(store, p.id, "sk-extra-secret-2", "Cadangan");
    const current = store.dumpTables() as BackupData["tables"];
    const exported = JSON.parse(JSON.stringify(current)) as BackupData["tables"];
    expect(stripSecrets(exported)).toBe(3);
    expect(JSON.stringify(exported)).not.toContain("sk-main-secret");
    expect(JSON.stringify(exported)).not.toContain("sk-extra-secret");
    // Restoring that backup over the same installation keeps all three keys
    expect(keepSecrets(exported, current)).toBe(3);
    store.replaceTables(exported, []);
    expect(resolveProvider(store, p.id).keys.map((k) => k.key)).toEqual(["sk-main-secret", "sk-extra-secret-1", "sk-extra-secret-2"]);
  });
});
