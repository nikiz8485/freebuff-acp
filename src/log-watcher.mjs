// Tails the Freebuff chat log (log.jsonl) for turn-end and error signals.
import fs from "node:fs";

const ERROR_PATTERN =
  /capacity|rate.?limit|free hours|free session|usage limit|out of (free )?hours|not available in your country|too many requests|quota|limit reached|refus/i;

export class LogTail {
  constructor(filePath) {
    this.filePath = filePath;
    this.offset = 0;
    this.partial = "";
  }

  // Call before a prompt so old lines are ignored.
  reset() {
    try {
      this.offset = fs.statSync(this.filePath).size;
    } catch {
      this.offset = 0;
    }
    this.partial = "";
  }

  // Returns { grew, signals }. Call it again after reset (after the prompt is typed)
  // so the prompt echo lines that were written in between are picked up too.
  readNew() {
    let fd;
    try {
      fd = fs.openSync(this.filePath, "r");
    } catch {
      return { grew: false, signals: [] };
    }
    try {
      const size = fs.fstatSync(fd).size;
      if (size <= this.offset) return { grew: false, signals: [] };
      const length = size - this.offset;
      const buf = Buffer.alloc(length);
      fs.readSync(fd, buf, 0, length, this.offset);
      this.offset = size;
      const text = this.partial + buf.toString("utf8");
      const lines = text.split("\n");
      this.partial = lines.pop() || "";
      const signals = [];
      for (const line of lines) {
        if (!line.trim()) continue;
        let entry;
        try {
          entry = JSON.parse(line);
        } catch {
          continue;
        }
        const data = entry.data || {};
        if (
          typeof data.contextTokenCount === "number" &&
          Number.isFinite(data.contextTokenCount) &&
          data.contextTokenCount > 0 &&
          /Start agent/i.test(entry.msg || "")
        ) {
          signals.push({ type: "contextTokens", tokens: Math.round(data.contextTokenCount) });
        }
        if (data.shouldEndTurn === true && /End agent/i.test(entry.msg || "")) {
          signals.push({ type: "endTurn" });
        } else if (
          (entry.level === "ERROR" || entry.level === "FATAL") &&
          ERROR_PATTERN.test(`${entry.msg || ""} ${JSON.stringify(data)}`)
        ) {
          signals.push({ type: "error", message: String(entry.msg || data.message || "Freebuff reported an error") });
        }
      }
      return { grew: true, signals };
    } finally {
      fs.closeSync(fd);
    }
  }
}
