// One Freebuff session = one running freebuff TUI in a pseudo-terminal.
// Prompts are typed into the TUI; replies and tool calls are read from the
// chat transcript that Freebuff writes to disk.
import fs from "node:fs";
import path from "node:path";
import { spawnPty } from "./pty.mjs";
import { LogTail } from "./log-watcher.mjs";
import { TranscriptDiff, chatsDirFor, defaultConfigDir, listChatDirs, readTranscript } from "./transcript.mjs";
import { parseReasoningPicker, reasoningLabelFor, selectedLabelFromOutput } from "./reasoning.mjs";
import { estimateOutputTokens, makeUsage } from "./usage.mjs";

const ANSI = /\x1b\[[0-9;?<=>]*[ -/]*[@-~]|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[@-Z\\-_]/g;

function stripAnsi(text) {
  return String(text).replace(ANSI, "");
}

function cleanPrompt(text) {
  return String(text)
    .replace(/\r\n?/g, "\n")
    .replace(/\x1b\[20[01]~/g, "")
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1a\x1c-\x1f\x7f]/g, "");
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export class FreebuffSession {
  constructor(options = {}) {
    this.cwd = path.resolve(options.cwd || process.cwd());
    this.configDir = options.configDir || defaultConfigDir();
    this.bin = options.bin || process.env.FREEBUFF_ACP_BIN || "freebuff";
    this.trustAgents = options.trustAgents ?? process.env.FREEBUFF_ACP_TRUST_AGENTS !== "0";
    this.pollMs = options.pollMs || Number(process.env.FREEBUFF_ACP_POLL_MS || 200);
    this.idleMs = options.idleMs || Number(process.env.FREEBUFF_ACP_IDLE_MS || 120000);
    this.readyTimeoutMs = options.readyTimeoutMs || Number(process.env.FREEBUFF_ACP_READY_TIMEOUT_MS || 45000);
    this.onUpdate = options.onUpdate || (() => {});
    this.log = options.log || (() => {});
    this.spawn = options.spawnPty || spawnPty;

    this.chatsDir = chatsDirFor(this.configDir, this.cwd);
    this.chatId = null;
    this.chatDir = null;
    this.messagesPath = null;
    this.logPath = null;
    this.logTail = null;
    this.diff = new TranscriptDiff();
    this.child = null;
    this.exited = false;
    this.busy = false;
    this.cancelRequested = false;
    this.cancelledAt = 0;
    this.pending = null;
    this.timer = null;
    this.sawOutput = "";
    this.recentOutput = "";
    this.outputLength = 0;
    this.started = false;
    this.reasoningEffort = null;
    this.appliedReasoningEffort = null;
    this.turnInputTokens = 0;
  }

  /** Output written since a mark taken from outputLength. */
  _outputSince(mark) {
    const available = this.outputLength - mark;
    if (available <= 0) return "";
    return this.recentOutput.slice(Math.max(0, this.recentOutput.length - available));
  }

  async _waitForOutput(mark, predicate, timeoutMs) {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      const output = this._outputSince(mark);
      if (predicate(output)) return output;
      await sleep(50);
    }
    return null;
  }

  setReasoningEffort(effort) {
    this.reasoningEffort = effort;
  }

  async start() {
    if (this.started) return { chatId: this.chatId, chatDir: this.chatDir };
    if (!fs.existsSync(this.cwd)) throw new Error(`Working directory does not exist: ${this.cwd}`);
    const before = new Set(listChatDirs(this.chatsDir));
    const startedAt = Date.now();
    let readyOutput = false;
    let dirSeenAt = 0;

    const args = ["--cwd", this.cwd];
    if (this.trustAgents) args.push("--trust-agents");

    this.child = this.spawn({
      bin: this.bin,
      args,
      cwd: this.cwd,
      onData: (data) => {
        const clean = stripAnsi(data);
        this.outputLength += clean.length;
        this.recentOutput = (this.recentOutput + clean).slice(-20000);
        this.sawOutput = (this.sawOutput + clean).slice(-4000);
        if (/Enter a coding task/i.test(this.sawOutput)) readyOutput = true;
      },
      onExit: (info) => {
        this.exited = true;
        this.log(`freebuff process exited: ${JSON.stringify(info)}`);
        if (this.busy && this.pending) this._finalize("cancelled");
      },
    });

    while (Date.now() - startedAt < this.readyTimeoutMs) {
      if (this.exited) throw new Error("freebuff exited before the session was ready");
      if (!this.chatDir) {
        const fresh = listChatDirs(this.chatsDir).filter((name) => !before.has(name));
        if (fresh.length > 0) {
          fresh.sort();
          this.chatId = fresh[fresh.length - 1];
          this.chatDir = path.join(this.chatsDir, this.chatId);
          this.messagesPath = path.join(this.chatDir, "chat-messages.json");
          this.logPath = path.join(this.chatDir, "log.jsonl");
          this.logTail = new LogTail(this.logPath);
          this.logTail.reset();
          dirSeenAt = Date.now();
        }
      }
      if (this.chatDir && (readyOutput || Date.now() - dirSeenAt > 1500)) {
        await sleep(300);
        this.timer = setInterval(() => this._tick(), this.pollMs);
        if (this.timer.unref) this.timer.unref();
        this.started = true;
        return { chatId: this.chatId, chatDir: this.chatDir };
      }
      await sleep(100);
    }
    this.close();
    throw new Error("freebuff did not become ready in time (is `freebuff` installed and logged in?)");
  }

  async prompt(text) {
    if (this.exited) throw new Error("The freebuff session has ended");
    if (this.busy) throw new Error("This session is already running a prompt");
    // Lazy start: ACP hosts create sessions to probe the provider, without a
    // prompt. Start the TUI only when there is real work to type into it.
    if (!this.started) await this.start();
    if (this.reasoningEffort && this.appliedReasoningEffort !== this.reasoningEffort) {
      await this._applyReasoning(this.reasoningEffort);
    }

    const existing = this.messagesPath ? readTranscript(this.messagesPath) : null;
    this.baseIndex = existing ? existing.length : 0;
    this.messageChunksThisTurn = 0;
    this.busy = true;
    this.cancelRequested = false;
    this.turnInputTokens = 0;
    this.turnStartedAt = Date.now();
    this.lastActivity = Date.now();
    if (this.logTail) this.logTail.reset();

    const paste = "\x1b[200~" + cleanPrompt(text) + "\x1b[201~";
    this.child.write(paste);
    await sleep(250);
    this.child.write("\r");
    this.log("prompt sent");

    return new Promise((resolve) => {
      this.pending = { resolve };
    });
  }

  async _openReasoningPicker() {
    const mark = this.outputLength;
    this.child.write("/reasoning");
    await sleep(250);
    this.child.write("\r");
    const output = await this._waitForOutput(
      mark,
      (text) => text.includes("• Reasoning") && text.includes("Esc back"),
      6000,
    );
    if (!output) throw new Error("Freebuff did not open its reasoning picker.");
    const picker = parseReasoningPicker(output);
    if (!picker || picker.selectedIndex < 0) {
      throw new Error("Could not read Freebuff's reasoning picker.");
    }
    return picker;
  }

  /** From the reasoning submenu: Esc returns to the model list, Esc closes it. */
  async _closeReasoningSubmenu() {
    this.child.write("\x1b");
    await sleep(400);
    this.child.write("\x1b");
    await sleep(500);
  }

  /** Close the main model picker that remains open after Esc in the submenu. */
  async _closeModelPicker() {
    this.child.write("\x1b");
    await sleep(550);
  }

  async _applyReasoning(effort) {
    const picker = await this._openReasoningPicker().catch(async (error) => {
      await this._closeReasoningSubmenu().catch(() => {});
      throw error;
    });
    const target = reasoningLabelFor(effort, picker.options);
    if (!target || !picker.options.includes(target)) {
      await this._closeReasoningSubmenu();
      throw new Error(
        `Freebuff's current model (${picker.model}) does not offer reasoning level "${effort}". ` +
          `Available levels: ${picker.options.join(", ")}.`,
      );
    }

    let current = picker.selectedLabel;
    if (current !== target) {
      const count = picker.options.length;
      const from = picker.options.indexOf(current);
      const to = picker.options.indexOf(target);
      const down = (to - from + count) % count;
      const up = (from - to + count) % count;
      const useUp = up < down;
      const key = useUp ? "\x1b[A" : "\x1b[B";
      const steps = useUp ? up : down;
      for (let i = 0; i < steps; i++) {
        const index = picker.options.indexOf(current);
        const expected = picker.options[(index + (useUp ? -1 : 1) + count) % count];
        const mark = this.outputLength;
        this.child.write(key);
        const changed = await this._waitForOutput(
          mark,
          (text) => selectedLabelFromOutput(text, picker.options) === expected,
          2000,
        );
        if (!changed) {
          await this._closeReasoningSubmenu();
          throw new Error(`Freebuff did not move its reasoning selection to "${target}".`);
        }
        current = expected;
      }
      // Enter saves the selected level and returns to the model list.
      this.child.write("\r");
      await sleep(900);
      await this._closeModelPicker();

      // Reopen the picker to prove the selection was saved before any prompt.
      const verify = await this._openReasoningPicker().catch(async (error) => {
        await this._closeReasoningSubmenu().catch(() => {});
        throw error;
      });
      const saved = verify.selectedLabel;
      await this._closeReasoningSubmenu();
      if (saved !== target) {
        throw new Error(`Freebuff kept reasoning level "${saved}" instead of "${target}".`);
      }
    } else {
      await this._closeReasoningSubmenu();
    }
    this.appliedReasoningEffort = effort;
    this.log(`reasoning set to ${effort} (${target})`);
  }

  async cancel() {
    if (!this.busy) return;
    this.cancelRequested = true;
    this.cancelledAt = Date.now();
    this.child.write("\x1b");
    this.log("cancel sent");
    // The TUI stops the turn on Escape; wait briefly for its end-of-turn line,
    // then answer the host in any case.
    setTimeout(() => {
      if (this.busy) this._finalize("cancelled");
    }, 1500);
  }

  close() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    if (this.child && !this.exited) this.child.kill();
    if (this.pending) this._finalize("cancelled");
  }

  _tick() {
    if (!this.busy || !this.messagesPath) return;
    let changed = false;
    const messages = readTranscript(this.messagesPath);
    if (messages) {
      const updates = this.diff.apply(messages, this.baseIndex || 0);
      for (const update of updates) {
        if (update.sessionUpdate === "agent_message_chunk") this.messageChunksThisTurn++;
        this.onUpdate(update);
        changed = true;
      }
    }

    if (this.logTail) {
      const { grew, signals } = this.logTail.readNew();
      if (grew) changed = true;
      for (const signal of signals) {
        if (signal.type === "contextTokens") {
          this.turnInputTokens += signal.tokens;
          this.lastActivity = Date.now();
          continue;
        }
        if (signal.type === "endTurn") {
          this.lastActivity = Date.now();
          if (!this.cancelRequested) this._finalize("end_turn");
          return;
        }
        if (signal.type === "error") {
          this.onUpdate({
            sessionUpdate: "agent_message_chunk",
            content: { type: "text", text: `[Freebuff] ${signal.message}\n` },
          });
          this.lastActivity = Date.now();
          this._finalize("refusal");
          return;
        }
      }
    }

    if (changed) this.lastActivity = Date.now();
    if (Date.now() - this.lastActivity > this.idleMs) {
      this._finalize("end_turn");
    }
  }

  _finalize(stopReason) {
    if (!this.busy) return;
    // Last look at the transcript so the final text is not lost.
    let messages = null;
    if (this.messagesPath) {
      messages = readTranscript(this.messagesPath);
      if (messages) {
        for (const update of this.diff.apply(messages, this.baseIndex || 0)) {
          if (update.sessionUpdate === "agent_message_chunk") this.messageChunksThisTurn++;
          this.onUpdate(update);
        }
      }
    }
    const output = estimateOutputTokens(messages || [], this.baseIndex || 0);
    const usage = makeUsage({
      inputTokens: this.turnInputTokens,
      outputTokens: output.outputTokens,
      thoughtTokens: output.thoughtTokens,
    });
    const pending = this.pending;
    this.pending = null;
    this.busy = false;
    this.cancelRequested = false;
    const reason = stopReason === "cancelled" ? "cancelled" : stopReason;
    if (pending) pending.resolve({ stopReason: reason, ...(usage ? { usage } : {}) });
  }
}
