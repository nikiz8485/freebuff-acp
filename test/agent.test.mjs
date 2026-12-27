import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AcpAgent, PROTOCOL_VERSION } from "../src/agent.mjs";

function makeAgent() {
  const sent = [];
  let resolvePrompt;
  const created = [];
  class FakeSession {
    constructor(options) {
      this.options = options;
      this.closed = false;
      this.cancelled = false;
      this.prompts = [];
      this.reasoningEfforts = [];
      this.startCalls = 0;
      created.push(this);
    }
    async start() {
      this.startCalls++;
      return { chatId: "chat-1", chatDir: "/tmp/chat-1" };
    }
    setReasoningEffort(effort) {
      this.reasoningEfforts.push(effort);
    }
    async prompt(text) {
      this.prompts.push(text);
      return new Promise((resolve) => {
        resolvePrompt = resolve;
      });
    }
    async cancel() {
      this.cancelled = true;
      resolvePrompt({ stopReason: "cancelled" });
    }
    close() {
      this.closed = true;
    }
  }
  const agent = new AcpAgent({
    send: (message) => sent.push(message),
    createSession: (options) => new FakeSession(options),
  });
  return {
    agent,
    sent,
    created,
    finish: (stopReason, usage) => resolvePrompt({ stopReason, ...(usage ? { usage } : {}) }),
  };
}

const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "fb-acp-agent-"));

test("initialize returns protocol version and capabilities", async () => {
  const { agent } = makeAgent();
  const res = await agent.handle({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: 1 } });
  assert.equal(res.result.protocolVersion, PROTOCOL_VERSION);
  assert.equal(res.result.agentCapabilities.loadSession, false);
  assert.deepEqual(res.result.authMethods, []);
  assert.equal(res.result.agentInfo.name, "freebuff-acp");
});

test("session flow streams updates and returns stopReason", async () => {
  const { agent, sent, created, finish } = makeAgent();
  const createdRes = await agent.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "session/new",
    params: { cwd, mcpServers: [] },
  });
  const sessionId = createdRes.result.sessionId;
  assert.ok(sessionId);
  assert.equal(created.length, 1);

  const promptPromise = agent.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "session/prompt",
    params: { sessionId, prompt: [{ type: "text", text: "Hello" }] },
  });
  await new Promise((r) => setImmediate(r));
  created[0].options.onUpdate({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } });
  finish("end_turn");
  const res = await promptPromise;
  assert.deepEqual(res, { jsonrpc: "2.0", id: 2, result: { stopReason: "end_turn" } });
  assert.deepEqual(sent[0], {
    jsonrpc: "2.0",
    method: "session/update",
    params: {
      sessionId,
      update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hi" } },
    },
  });
});

test("session/prompt passes prompt usage back to the host", async () => {
  const { agent, finish } = makeAgent();
  const { result } = await agent.handle({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd } });
  const promptPromise = agent.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "session/prompt",
    params: { sessionId: result.sessionId, prompt: [{ type: "text", text: "Hello" }] },
  });
  await new Promise((r) => setImmediate(r));
  const usage = { totalTokens: 30, inputTokens: 20, outputTokens: 10, thoughtTokens: 4 };
  finish("end_turn", usage);
  const res = await promptPromise;
  assert.deepEqual(res.result, { stopReason: "end_turn", usage });
});

test("prompt rejects non-text content and unknown sessions", async () => {
  const { agent } = makeAgent();
  const createdRes = await agent.handle({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd } });
  const sessionId = createdRes.result.sessionId;
  const bad = await agent.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "session/prompt",
    params: { sessionId, prompt: [{ type: "image", data: "x" }] },
  });
  assert.equal(bad.error.code, -32602);
  const unknown = await agent.handle({
    jsonrpc: "2.0",
    id: 3,
    method: "session/prompt",
    params: { sessionId: "nope", prompt: [{ type: "text", text: "hi" }] },
  });
  assert.equal(unknown.error.code, -32000);
});

test("cancel ends a running prompt with stopReason cancelled", async () => {
  const { agent, created } = makeAgent();
  const { result } = await agent.handle({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd } });
  const sessionId = result.sessionId;
  const promptPromise = agent.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "session/prompt",
    params: { sessionId, prompt: [{ type: "text", text: "Hello" }] },
  });
  await new Promise((r) => setImmediate(r));
  const cancelRes = await agent.handle({ jsonrpc: "2.0", method: "session/cancel", params: { sessionId } });
  assert.equal(cancelRes, null);
  assert.equal(created[0].cancelled, true);
  const res = await promptPromise;
  assert.equal(res.result.stopReason, "cancelled");
});

test("unknown method and bad session/new cwd return errors", async () => {
  const { agent } = makeAgent();
  const unknown = await agent.handle({ jsonrpc: "2.0", id: 1, method: "foo/bar", params: {} });
  assert.equal(unknown.error.code, -32601);
  const missing = await agent.handle({ jsonrpc: "2.0", id: 2, method: "session/new", params: {} });
  assert.equal(missing.error.code, -32602);
  const notDir = await agent.handle({ jsonrpc: "2.0", id: 3, method: "session/new", params: { cwd: "/definitely/not/here" } });
  assert.equal(notDir.error.code, -32000);
});

test("invalid json-rpc message is rejected", async () => {
  const { agent } = makeAgent();
  const res = await agent.handle({ jsonrpc: "2.0", id: 5, method: 42 });
  assert.equal(res.error.code, -32600);
});

test("session/new advertises reasoning and set_config_option updates it without starting Freebuff", async () => {
  const { agent, created } = makeAgent();
  const createdRes = await agent.handle({
    jsonrpc: "2.0",
    id: 1,
    method: "session/new",
    params: { cwd, mcpServers: [] },
  });
  const sessionId = createdRes.result.sessionId;
  const option = createdRes.result.configOptions.find((item) => item.category === "thought_level");
  assert.ok(option);
  assert.equal(option.type, "select");
  assert.equal(option.id, "reasoning_effort");
  assert.deepEqual(option.options.map((choice) => choice.value), ["minimal", "low", "high", "max"]);
  assert.equal(option.currentValue, "low");
  assert.equal(created[0].startCalls, 0);

  const updated = await agent.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "session/set_config_option",
    params: { sessionId, configId: "reasoning_effort", value: "high" },
  });
  assert.equal(updated.result.configOptions[0].currentValue, "high");
  assert.deepEqual(created[0].reasoningEfforts, ["high"]);
  assert.equal(created[0].startCalls, 0);
});

test("set_config_option rejects an unknown option, bad value, or unknown session", async () => {
  const { agent } = makeAgent();
  const { result } = await agent.handle({ jsonrpc: "2.0", id: 1, method: "session/new", params: { cwd } });
  const sessionId = result.sessionId;
  const badId = await agent.handle({
    jsonrpc: "2.0",
    id: 2,
    method: "session/set_config_option",
    params: { sessionId, configId: "model", value: "high" },
  });
  assert.equal(badId.error.code, -32602);
  const badValue = await agent.handle({
    jsonrpc: "2.0",
    id: 3,
    method: "session/set_config_option",
    params: { sessionId, configId: "reasoning_effort", value: "extreme" },
  });
  assert.equal(badValue.error.code, -32602);
  const noSession = await agent.handle({
    jsonrpc: "2.0",
    id: 4,
    method: "session/set_config_option",
    params: { sessionId: "nope", configId: "reasoning_effort", value: "high" },
  });
  assert.equal(noSession.error.code, -32000);
});
