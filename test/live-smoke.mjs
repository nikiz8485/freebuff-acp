#!/usr/bin/env node
// Live smoke test: drives the real `freebuff` CLI through freebuff-acp.
// Usage: node test/live-smoke.mjs <project-dir> ["prompt"]
// This uses your Freebuff account, so it is not part of `npm test`.
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const bin = path.join(here, "..", "src", "cli.mjs");
const cwd = path.resolve(process.argv[2] || process.cwd());
const promptText = process.argv[3] || "Reply with exactly: ACP_OK";

const child = spawn(process.execPath, [bin], {
  stdio: ["pipe", "pipe", "inherit"],
  env: { ...process.env, FREEBUFF_ACP_DEBUG: "1" },
});

let buffer = "";
let seenText = "";
let nextId = 1;
const pending = new Map();
let sessionId = null;
let timedOut = false;

function rpc(method, params) {
  const id = nextId++;
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  return new Promise((resolve, reject) => pending.set(id, { resolve, reject }));
}

child.stdout.on("data", (chunk) => {
  buffer += chunk.toString("utf8");
  const lines = buffer.split("\n");
  buffer = lines.pop() || "";
  for (const line of lines) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id !== undefined && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(msg.error.message));
      else p.resolve(msg.result);
    } else if (msg.method === "session/update") {
      const u = msg.params.update;
      if (u.sessionUpdate === "agent_message_chunk") {
        seenText += u.content.text;
        process.stdout.write(u.content.text);
      } else if (u.sessionUpdate === "tool_call") {
        console.log(`\n[tool ${u.kind}] ${u.title}`);
      } else if (u.sessionUpdate === "agent_thought_chunk") {
        process.stdout.write(".");
      }
    }
  }
});

const timer = setTimeout(() => {
  timedOut = true;
  console.error("\nTimed out after 180s");
  child.kill();
  process.exit(1);
}, 180000);
timer.unref();

try {
  const init = await rpc("initialize", { protocolVersion: 1, clientCapabilities: {} });
  console.log("initialize:", JSON.stringify(init.agentCapabilities));
  const session = await rpc("session/new", { cwd, mcpServers: [] });
  sessionId = session.sessionId;
  console.log("session:", sessionId);
  const result = await rpc("session/prompt", { sessionId, prompt: [{ type: "text", text: promptText }] });
  console.log("\nstopReason:", result.stopReason);
  if (!seenText.trim()) {
    console.error("No assistant text was received");
    process.exit(1);
  }
  if (!seenText.includes("ACP_OK") && promptText.includes("ACP_OK")) {
    console.error("Reply did not contain ACP_OK");
    process.exit(1);
  }
  console.log("live smoke test passed");
  process.exit(0);
} catch (err) {
  if (!timedOut) console.error("live smoke test failed:", err.message);
  process.exit(1);
} finally {
  if (sessionId) {
    try {
      child.stdin.end();
    } catch {
      // Ignore.
    }
  }
}
