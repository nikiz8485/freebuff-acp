// Approximate token usage for T3 Code.
//
// Freebuff 0.2.39 writes contextTokenCount to log.jsonl for each model step,
// but it does not write exact per-turn input/output token counts to disk.
// We sum the step context counts and estimate output from generated text and
// tool inputs. T3 Code shows these numbers as normal ACP PromptResponse.usage.

export function estimateOutputTokens(messages, startIndex = 0) {
  let chars = 0;
  let thoughtChars = 0;
  for (let i = startIndex; i < (messages || []).length; i++) {
    const msg = messages[i];
    if (!msg || msg.variant !== "ai") continue;
    const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
    if (blocks.length === 0 && typeof msg.content === "string") {
      chars += msg.content.length;
      continue;
    }
    for (const block of blocks) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.content === "string") {
        chars += block.content.length;
        if (block.textType === "reasoning") thoughtChars += block.content.length;
      } else if (block.type === "tool" && block.input != null) {
        try {
          chars += JSON.stringify(block.input).length;
        } catch {
          // Ignore values that cannot be turned into JSON.
        }
      }
    }
  }
  return {
    outputTokens: Math.ceil(chars / 4),
    thoughtTokens: Math.ceil(thoughtChars / 4),
  };
}

/** Build an ACP Usage object. Returns null when there is nothing to report. */
export function makeUsage({ inputTokens = 0, outputTokens = 0, thoughtTokens = 0 } = {}) {
  const input = Math.max(0, Math.round(Number(inputTokens) || 0));
  const output = Math.max(0, Math.round(Number(outputTokens) || 0));
  if (input === 0 && output === 0) return null;
  const thought = Math.min(output, Math.max(0, Math.round(Number(thoughtTokens) || 0)));
  return {
    totalTokens: input + output,
    inputTokens: input,
    outputTokens: output,
    ...(thought > 0 ? { thoughtTokens: thought } : {}),
  };
}
