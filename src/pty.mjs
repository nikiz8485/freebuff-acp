// Starts a command inside a pseudo-terminal (the Freebuff TUI needs a TTY).
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

/**
 * The Windows CLI is a native .exe inside the Freebuff config directory; the
 * `freebuff` command on PATH is only a .cmd shim, which a PTY cannot start
 * directly. Prefer the real executable and keep FREEBUFF_ACP_BIN as override.
 */
export function resolveWindowsBin(bin) {
  const explicit = bin && bin !== "freebuff" ? bin : process.env.FREEBUFF_ACP_BIN;
  if (explicit) return explicit;
  const configDir =
    process.env.FREEBUFF_ACP_CONFIG_DIR ||
    process.env.FREEBUFF_CONFIG_DIR ||
    path.join(os.homedir(), ".config", "manicode");
  const exe = path.join(configDir, "freebuff.exe");
  return fs.existsSync(exe) ? exe : bin;
}

export function spawnPty({ bin, args, cwd, env, onData, onExit }) {
  const childEnv = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...(env || {}) };

  if (process.platform === "win32") {
    const pty = require("node-pty");
    const exe = resolveWindowsBin(bin);
    const proc = pty.spawn(exe, args, {
      name: "xterm-256color",
      cols: 160,
      rows: 48,
      cwd,
      env: childEnv,
      useConpty: true,
    });
    proc.onData((data) => onData && onData(data));
    proc.onExit(({ exitCode, signal }) => onExit && onExit({ code: exitCode, signal: signal || null }));
    return {
      write(text) {
        try {
          proc.write(text);
        } catch {
          // The PTY may already be gone.
        }
      },
      kill() {
        try {
          proc.kill();
        } catch {
          // Already gone.
        }
      },
    };
  }

  let child;
  if (process.platform === "linux") {
    // util-linux script: -q quiet, -f flush, -e return child exit code, -c command
    const command = [bin, ...args].map(shellQuote).join(" ");
    child = spawn("script", ["-qfec", command, "/dev/null"], { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
  } else if (process.platform === "darwin") {
    // BSD script: script [-q] file command [args...]
    child = spawn("script", ["-q", "/dev/null", bin, ...args], { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
  } else {
    throw new Error(`freebuff-acp cannot open a pseudo-terminal on ${process.platform}`);
  }

  child.stdout.on("data", (chunk) => onData && onData(chunk.toString("utf8")));
  child.stderr.on("data", () => {});
  child.on("error", (err) => onExit && onExit({ code: null, error: err }));
  child.on("exit", (code, signal) => onExit && onExit({ code, signal }));

  return {
    write(text) {
      if (child.stdin.writable) child.stdin.write(text);
    },
    kill() {
      try {
        child.kill("SIGTERM");
      } catch {
        // Already gone.
      }
    },
  };
}
