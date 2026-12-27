import assert from "node:assert/strict";
import test from "node:test";
import { estimateOutputTokens, makeUsage } from "../src/usage.mjs";

test("estimateOutputTokens counts text, reasoning and tool inputs", () => {
  const messages = [
    { variant: "user", content: "ignored" },
    {
      variant: "ai",
      blocks: [
        { type: "text", content: "12345678", textType: "text" },
        { type: "text", content: "abcd", textType: "reasoning" },
        { type: "tool", input: { path: "a.js" } },
      ],
    },
  ];
  const result = estimateOutputTokens(messages, 0);
  assert.equal(result.outputTokens, 7);
  assert.equal(result.thoughtTokens, 1);
});

test("estimateOutputTokens starts at the turn message index", () => {
  const messages = [
    { variant: "ai", blocks: [{ type: "text", content: "old text that must not count" }] },
    { variant: "ai", blocks: [{ type: "text", content: "new" }] },
  ];
  assert.equal(estimateOutputTokens(messages, 1).outputTokens, 1);
});

test("makeUsage builds ACP usage and clamps thought tokens", () => {
  assert.deepEqual(makeUsage({ inputTokens: 100, outputTokens: 10, thoughtTokens: 4 }), {
    totalTokens: 110,
    inputTokens: 100,
    outputTokens: 10,
    thoughtTokens: 4,
  });
  assert.deepEqual(makeUsage({ inputTokens: 100, outputTokens: 2, thoughtTokens: 9 }), {
    totalTokens: 102,
    inputTokens: 100,
    outputTokens: 2,
    thoughtTokens: 2,
  });
  assert.equal(makeUsage({ inputTokens: 0, outputTokens: 0 }), null);
});
