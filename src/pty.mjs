// Starts a command inside a pseudo-terminal (the Freebuff TUI needs a TTY).
import { spawn } from "node:child_process";

function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function spawnPty({ bin, args, cwd, env, onData, onExit }) {
  const childEnv = { ...process.env, TERM: "xterm-256color", COLORTERM: "truecolor", ...(env || {}) };
  let child;
  if (process.platform === "linux") {
    // util-linux script: -q quiet, -f flush, -e return child exit code, -c command
    const command = [bin, ...args].map(shellQuote).join(" ");
    child = spawn("script", ["-qfec", command, "/dev/null"], { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
  } else if (process.platform === "darwin") {
    // BSD script: script [-q] file command [args...]
    child = spawn("script", ["-q", "/dev/null", bin, ...args], { cwd, env: childEnv, stdio: ["pipe", "pipe", "pipe"] });
  } else {
    throw new Error("freebuff-acp uses script(1) to open a pseudo-terminal; this platform is not supported yet");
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
