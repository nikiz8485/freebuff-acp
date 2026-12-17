#!/usr/bin/env node
// freebuff-acp: stdio entry point. Newline-delimited JSON-RPC on stdin/stdout,
// stdout carries protocol messages only. Logs go to stderr.
import path from "node:path";
import { fileURLToPath } from "node:url";
import readline from "node:readline";
import { AcpAgent } from "./agent.mjs";

export function startCli() {
  const debug = Boolean(process.env.FREEBUFF_ACP_DEBUG);
  const log = (text) => {
    if (debug) process.stderr.write(`[freebuff-acp] ${text}\n`);
  };

  let stdoutBroken = false;
  const send = (message) => {
    if (stdoutBroken) return;
    try {
      process.stdout.write(JSON.stringify(message) + "\n");
    } catch {
      stdoutBroken = true;
    }
  };
  process.stdout.on("error", () => {
    stdoutBroken = true;
  });

  const agent = new AcpAgent({ send, log });
  const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });

  rl.on("line", (line) => {
    const trimmed = line.trim();
    if (!trimmed) return;
    let message;
    try {
      message = JSON.parse(trimmed);
    } catch {
      send({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } });
      return;
    }
    agent.handle(message).then((response) => {
      if (response) send(response);
    });
  });

  const shutdown = () => {
    agent.close();
    process.exit(0);
  };
  rl.on("close", shutdown);
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  startCli();
}
