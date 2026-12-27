import assert from "node:assert/strict";
import test from "node:test";
import { mapToolKind, toolTitle, TranscriptDiff, chatsDirFor } from "../src/transcript.mjs";
import { LogTail } from "../src/log-watcher.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

test("tool kinds map common Freebuff tools", () => {
  assert.equal(mapToolKind("read_file"), "read");
  assert.equal(mapToolKind("write_file"), "edit");
  assert.equal(mapToolKind("run_terminal_command"), "execute");
  assert.equal(mapToolKind("code_search"), "search");
  assert.equal(mapToolKind("web_search"), "fetch");
  assert.equal(mapToolKind("spawn_agents"), "other");
});

test("tool titles include a short input summary", () => {
  assert.equal(toolTitle({ toolName: "run_terminal_command", input: { command: "ls -la" } }), "run_terminal_command: ls -la");
  assert.equal(toolTitle({ toolName: "write_file", input: { file_path: "src/a.js" } }), "write_file: src/a.js");
  assert.equal(toolTitle({ toolName: "think", input: {} }), "think");
  const long = toolTitle({ toolName: "run_terminal_command", input: { command: "x".repeat(300) } });
  assert.ok(long.endsWith("..."));
  assert.ok(long.length < 130);
});

test("chats directory is keyed by the project directory name", () => {
  const dir = chatsDirFor("/home/me/.config/manicode", "/work/app");
  assert.equal(dir, path.join("/home/me/.config/manicode", "projects", "app", "chats"));
});

test("transcript diff emits text deltas only once", () => {
  const diff = new TranscriptDiff();
  const messages = [
    { id: "u1", variant: "user", content: "hi" },
    { id: "a1", variant: "ai", blocks: [{ type: "text", content: "Hel" }] },
  ];
  assert.deepEqual(diff.apply(messages), [
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Hel" } },
  ]);
  assert.deepEqual(diff.apply(messages), []);

  messages[1].blocks[0].content = "Hello";
  assert.deepEqual(diff.apply(messages), [
    { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "lo" } },
  ]);
});

test("reasoning text becomes thought chunks", () => {
  const diff = new TranscriptDiff();
  const updates = diff.apply([
    { id: "a1", variant: "ai", blocks: [{ type: "text", content: "hmm", textType: "reasoning" }] },
  ]);
  assert.deepEqual(updates, [
    { sessionUpdate: "agent_thought_chunk", content: { type: "text", text: "hmm" } },
  ]);
});

test("tool blocks become tool_call and tool_call_update", () => {
  const diff = new TranscriptDiff();
  const messages = [
    {
      id: "a1",
      variant: "ai",
      blocks: [{ type: "tool", toolCallId: "t1", toolName: "write_file", input: { file_path: "a.js" } }],
    },
  ];
  assert.deepEqual(diff.apply(messages), [
    {
      sessionUpdate: "tool_call",
      toolCallId: "t1",
      title: "write_file: a.js",
      kind: "edit",
      status: "in_progress",
      rawInput: { file_path: "a.js" },
    },
  ]);
  messages[0].blocks[0].output = "Created a.js";
  assert.deepEqual(diff.apply(messages), [
    {
      sessionUpdate: "tool_call_update",
      toolCallId: "t1",
      status: "completed",
      content: [{ type: "content", content: { type: "text", text: "Created a.js" } }],
      rawOutput: "Created a.js",
    },
  ]);
  assert.deepEqual(diff.apply(messages), []);
});

test("failed tool calls are marked failed", () => {
  const diff = new TranscriptDiff();
  const updates = diff.apply([
    {
      id: "a1",
      variant: "ai",
      blocks: [{ type: "tool", toolCallId: "t1", toolName: "run_terminal_command", input: {}, error: "exit 1" }],
    },
  ]);
  assert.equal(updates[1].status, "failed");
  assert.equal(updates[1].content[0].content.text, "exit 1");
});

test("messages before startIndex are ignored", () => {
  const diff = new TranscriptDiff();
  const old = [
    { id: "a1", variant: "ai", blocks: [{ type: "text", content: "old" }] },
    { id: "u2", variant: "user", content: "next" },
    { id: "a2", variant: "ai", blocks: [{ type: "text", content: "new" }] },
  ];
  const updates = diff.apply(old, 2);
  assert.deepEqual(updates.map((u) => u.content.text), ["new"]);
});

test("log tail finds end-of-turn and refusal errors", () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fb-acp-test-"));
  const file = path.join(dir, "log.jsonl");
  fs.writeFileSync(file, "");
  const tail = new LogTail(file);
  tail.reset();

  const startLine = JSON.stringify({
    level: "DEBUG",
    msg: "Start agent base step 7 (x)",
    data: { contextTokenCount: 18095 },
  });
  fs.writeFileSync(file, startLine.slice(0, 10));
  assert.deepEqual(tail.readNew().signals, []);
  fs.appendFileSync(file, startLine.slice(10) + "\n");
  assert.deepEqual(tail.readNew().signals, [{ type: "contextTokens", tokens: 18095 }]);

  const endLine = JSON.stringify({
    level: "DEBUG",
    msg: "End agent base step 7 (x)",
    data: { shouldEndTurn: true },
  });
  fs.appendFileSync(file, endLine + "\n");
  assert.deepEqual(tail.readNew().signals, [{ type: "endTurn" }]);

  fs.appendFileSync(
    file,
    JSON.stringify({ level: "DEBUG", msg: "End agent base step 8 (x)", data: { shouldEndTurn: false } }) + "\n",
  );
  fs.appendFileSync(
    file,
    JSON.stringify({ level: "ERROR", msg: "You are out of free hours", data: {} }) + "\n",
  );
  const { signals } = tail.readNew();
  assert.equal(signals.length, 1);
  assert.equal(signals[0].type, "error");
  fs.rmSync(dir, { recursive: true, force: true });
});
