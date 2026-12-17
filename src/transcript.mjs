// Reads Freebuff chat transcripts and turns new blocks into ACP session updates.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export function defaultConfigDir() {
  return process.env.FREEBUFF_ACP_CONFIG_DIR || path.join(os.homedir(), ".config", "manicode");
}

// Freebuff stores chats under <config>/projects/<basename of project root>/chats/<chatId>/
export function chatsDirFor(configDir, cwd) {
  return path.join(configDir, "projects", path.basename(path.resolve(cwd)), "chats");
}

export function listChatDirs(chatsDir) {
  try {
    return fs
      .readdirSync(chatsDir, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name);
  } catch {
    return [];
  }
}

export function readTranscript(messagesPath) {
  try {
    const text = fs.readFileSync(messagesPath, "utf8");
    const data = JSON.parse(text);
    return Array.isArray(data) ? data : null;
  } catch {
    // Missing file or a write in progress: try again on the next poll.
    return null;
  }
}

const TOOL_KINDS = [
  [/^(read_file|read_files|read_terminal_output)$/i, "read"],
  [/^(write_file|str_replace|edit|create_plan|delete_file|move_file)$/i, "edit"],
  [/^(run_terminal_command|run_command|bash|terminal)$/i, "execute"],
  [/^(code_search|search|grep|glob)$/i, "search"],
  [/^(web_search|read_url|fetch|webfetch)$/i, "fetch"],
  [/^think$/i, "think"],
];

export function mapToolKind(name) {
  const value = String(name || "");
  for (const [re, kind] of TOOL_KINDS) {
    if (re.test(value)) return kind;
  }
  return "other";
}

export function toolTitle(block) {
  const name = block.toolName || "tool";
  const input = block.input || {};
  let detail = "";
  if (typeof input.command === "string") detail = input.command;
  else if (typeof input.file_path === "string") detail = input.file_path;
  else if (typeof input.path === "string") detail = input.path;
  else if (typeof input.prompt === "string") detail = input.prompt;
  detail = detail.replace(/\s+/g, " ").trim();
  if (detail.length > 100) detail = detail.slice(0, 97) + "...";
  return detail ? `${name}: ${detail}` : name;
}

function blockOutput(block) {
  if (typeof block.output === "string") return block.output;
  if (block.output != null) return JSON.stringify(block.output);
  if (typeof block.error === "string") return block.error;
  if (block.error != null) return JSON.stringify(block.error);
  return null;
}

// Keeps track of what was already sent. apply() can be called again after every
// poll, with the same message array, and only returns new deltas.
export class TranscriptDiff {
  constructor() {
    this.textLengths = new Map();
    this.tools = new Map();
    this.messageChunks = 0;
  }

  apply(messages, startIndex = 0) {
    const updates = [];
    for (let i = startIndex; i < messages.length; i++) {
      const msg = messages[i];
      if (!msg || msg.variant !== "ai") continue;
      const blocks = Array.isArray(msg.blocks) ? msg.blocks : [];
      const msgId = msg.id || `m${i}`;
      if (blocks.length === 0 && typeof msg.content === "string" && msg.content.length > 0) {
        // Some messages only carry the final text in "content".
        blocks.push({ type: "text", content: msg.content });
      }
      blocks.forEach((block, blockIndex) => {
        const key = `${msgId}:${blockIndex}`;
        if (block.type === "text") {
          const text = typeof block.content === "string" ? block.content : "";
          const sent = this.textLengths.get(key) || 0;
          if (text.length > sent) {
            const thought = block.textType === "reasoning";
            if (!thought) this.messageChunks++;
            updates.push({
              sessionUpdate: thought ? "agent_thought_chunk" : "agent_message_chunk",
              content: { type: "text", text: text.slice(sent) },
            });
            this.textLengths.set(key, text.length);
          }
        } else if (block.type === "tool") {
          const id = block.toolCallId || key;
          let state = this.tools.get(id);
          if (!state) {
            state = { outputText: null, status: null };
            this.tools.set(id, state);
            updates.push({
              sessionUpdate: "tool_call",
              toolCallId: id,
              title: toolTitle(block),
              kind: mapToolKind(block.toolName),
              status: "in_progress",
              rawInput: block.input ?? null,
            });
          }
          const out = blockOutput(block);
          if (out !== null) {
            const failed =
              Boolean(block.error) || block.status === "error" || block.isError === true || block.success === false;
            const status = failed ? "failed" : "completed";
            if (out !== state.outputText || status !== state.status) {
              state.outputText = out;
              state.status = status;
              updates.push({
                sessionUpdate: "tool_call_update",
                toolCallId: id,
                status,
                content: out ? [{ type: "content", content: { type: "text", text: out } }] : [],
                rawOutput: block.output ?? block.error ?? null,
              });
            }
          }
        }
      });
    }
    return updates;
  }
}
