#!/usr/bin/env node
/**
 * CI check of `Raffia acp` on the built app: start the executable the way a code editor does, send the ACP
 * `initialize` request on stdin and expect the answer on stdout; closing stdin must end the process.
 *
 *   node scripts/acp-smoke.mjs release/win-unpacked/Raffia.exe
 *   xvfb-run -a node scripts/acp-smoke.mjs release/linux-unpacked/raffia --no-sandbox
 *
 * Extra arguments after the executable are passed on (CI Linux: the unpacked chrome-sandbox has no setuid bit).
 */
import { spawn } from "node:child_process";

const exe = process.argv[2];
if (!exe) {
  console.error("usage: node scripts/acp-smoke.mjs <Raffia executable>");
  process.exit(2);
}

const child = spawn(exe, ["acp", ...process.argv.slice(3)], { stdio: ["pipe", "pipe", "pipe"] });
let out = "";
let err = "";
let answered = false;
const fail = (msg) => {
  console.error(`::error::Raffia acp: ${msg}`);
  console.error(`stdout: ${out.slice(0, 2000)}`);
  console.error(`stderr: ${err.slice(-3000)}`);
  child.kill();
  process.exit(1);
};
const timer = setTimeout(() => fail(answered ? "did not exit after stdin closed" : "no answer to initialize within 120 s"), 120_000);

child.stdout.setEncoding("utf8");
child.stderr.setEncoding("utf8");
child.stderr.on("data", (d) => (err += d));
child.stdout.on("data", (d) => {
  out += d;
  for (const line of out.split("\n").slice(0, -1)) {
    if (!line.trim()) continue;
    let msg;
    try {
      msg = JSON.parse(line);
    } catch {
      fail(`stdout is not pure JSON-RPC: ${line.slice(0, 200)}`);
    }
    if (msg.id === 1 && !answered) {
      if (msg.result?.protocolVersion !== 1 || msg.result?.agentInfo?.name !== "raffia-agent") fail(`unexpected answer: ${line.slice(0, 400)}`);
      answered = true;
      console.log(`✓ initialize → ${msg.result.agentInfo.title} ${msg.result.agentInfo.version} (ACP v${msg.result.protocolVersion})`);
      child.stdin.end();
    }
  }
});
child.on("error", (e) => fail(e.message));
child.on("exit", (code) => {
  clearTimeout(timer);
  if (!answered) fail(`exited (code ${code}) before answering`);
  console.log(`✓ exited with code ${code} after stdin closed`);
  process.exit(code === 0 ? 0 : 1);
});
child.stdin.write(`${JSON.stringify({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1, clientCapabilities: {} } })}\n`);
