// ACP (Agent Client Protocol) agent: JSON-RPC methods over stdio.
import crypto from "node:crypto";
import fs from "node:fs";
import { FreebuffSession } from "./session.mjs";

export const PROTOCOL_VERSION = 1;

export const AGENT_CAPABILITIES = {
  loadSession: false,
  promptCapabilities: { image: false, audio: false, embeddedContext: false },
  mcpCapabilities: { http: false, sse: false },
};

class RpcError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export class AcpAgent {
  constructor(options = {}) {
    this.send = options.send;
    this.createSession =
      options.createSession || ((sessionOptions) => new FreebuffSession(sessionOptions));
    this.log = options.log || (() => {});
    this.sessions = new Map();
  }

  // Handles one parsed JSON-RPC message. Returns the response object for
  // requests, or null for notifications.
  async handle(message) {
    if (!message || typeof message !== "object" || message.jsonrpc !== "2.0" || typeof message.method !== "string") {
      if (message && message.id !== undefined && message.id !== null) {
        return { jsonrpc: "2.0", id: message.id, error: { code: -32600, message: "Invalid Request" } };
      }
      return null;
    }
    const isRequest = message.id !== undefined && message.id !== null;
    try {
      const result = await this._dispatch(message.method, message.params || {});
      if (!isRequest) return null;
      return { jsonrpc: "2.0", id: message.id, result: result ?? null };
    } catch (err) {
      if (!isRequest) {
        this.log(`notification ${message.method} failed: ${err.message}`);
        return null;
      }
      const code = err instanceof RpcError ? err.code : -32603;
      return { jsonrpc: "2.0", id: message.id, error: { code, message: err.message } };
    }
  }

  async _dispatch(method, params) {
    switch (method) {
      case "initialize":
        return {
          protocolVersion: PROTOCOL_VERSION,
          agentCapabilities: AGENT_CAPABILITIES,
          authMethods: [],
          agentInfo: { name: "freebuff-acp", version: "0.1.0" },
        };

      case "session/new": {
        const cwd = params.cwd;
        if (typeof cwd !== "string" || cwd.length === 0) {
          throw new RpcError(-32602, "session/new needs a cwd");
        }
        if (!fs.existsSync(cwd) || !fs.statSync(cwd).isDirectory()) {
          throw new RpcError(-32000, `Working directory does not exist: ${cwd}`);
        }
        const sessionId = crypto.randomUUID();
        const session = await this.createSession({
          cwd,
          onUpdate: (update) => {
            this._notify("session/update", { sessionId, update });
          },
          log: (text) => this.log(`[${sessionId.slice(0, 8)}] ${text}`),
        });
        try {
          const info = await session.start();
          const entry = { session, chatId: info && info.chatId };
          this.sessions.set(sessionId, entry);
          this.log(`session ${sessionId} started for ${cwd} (chat ${entry.chatId})`);
          return { sessionId };
        } catch (err) {
          try {
            session.close();
          } catch {
            // Ignore cleanup errors.
          }
          throw new RpcError(-32000, err.message);
        }
      }

      case "session/prompt": {
        const entry = this._session(params.sessionId);
        const prompt = params.prompt;
        if (!Array.isArray(prompt)) throw new RpcError(-32602, "session/prompt needs a prompt array");
        const parts = [];
        for (const part of prompt) {
          if (!part || typeof part !== "object") continue;
          if (part.type === "text" && typeof part.text === "string") parts.push(part.text);
          else throw new RpcError(-32602, `Unsupported prompt content type: ${part.type}. freebuff-acp accepts text only.`);
        }
        const text = parts.join("\n").trim();
        if (!text) throw new RpcError(-32602, "session/prompt needs at least one text part");
        try {
          const { stopReason } = await entry.session.prompt(text);
          return { stopReason };
        } catch (err) {
          throw new RpcError(-32000, err.message);
        }
      }

      case "session/cancel": {
        const entry = this.sessions.get(params.sessionId);
        if (entry) await entry.session.cancel();
        return null;
      }

      case "session/set_mode":
        throw new RpcError(-32601, "session/set_mode is not supported by freebuff-acp");

      default:
        throw new RpcError(-32601, `Method not found: ${method}`);
    }
  }

  _session(sessionId) {
    if (typeof sessionId !== "string" || !this.sessions.has(sessionId)) {
      throw new RpcError(-32000, `Unknown session: ${sessionId}`);
    }
    return this.sessions.get(sessionId);
  }

  _notify(method, params) {
    this.send({ jsonrpc: "2.0", method, params });
  }

  close() {
    for (const entry of this.sessions.values()) {
      try {
        entry.session.close();
      } catch {
        // Ignore cleanup errors.
      }
    }
    this.sessions.clear();
  }
}
