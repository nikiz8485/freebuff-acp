# freebuff-acp

An [Agent Client Protocol](https://agentclientprotocol.com) (ACP) server for Freebuff.
It lets ACP hosts such as Zed, T3 Code, Orca and the Agent of Empires plugin run
Freebuff as a coding agent over stdio JSON-RPC. Node.js ≥ 18. Windows, Linux and macOS.

## Why / researched problems

| Problem | Source |
| --- | --- |
| ACP support is the most requested open feature in the Freebuff repo (20 👍, open since September 2025). Hosts that speak ACP cannot drive Freebuff. | [Issue #319](https://github.com/CodebuffAI/freebuff/issues/319) |
| Freebuff has no headless or print mode, and the device OAuth token from `~/.config/manicode/credentials.json` does not work with the paid `@codebuff/sdk` client. | [Issue #947](https://github.com/CodebuffAI/freebuff/issues/947) |
| Design thread for `freebuff --acp`: it has to live in the official CLI because the backend refuses third-party clients in free mode. Three upstream PR attempts are open and not merged. | [Issue #1799](https://github.com/CodebuffAI/freebuff/issues/1799) |

## How it works

`freebuff-acp` does not reimplement the Freebuff API and it does not use the SDK.
It starts the official `freebuff` program in a pseudo-terminal (`script(1)` on
Linux/macOS, ConPTY through `node-pty` on Windows), types the prompt into the
normal TUI and reads what Freebuff writes to disk:

```
~/.config/manicode/projects/<project-name>/chats/<chat-id>/
  chat-messages.json   -> text, reasoning and tool blocks (streamed as ACP updates)
  log.jsonl            -> "End agent ... shouldEndTurn:true" marks the end of a turn
```

Because the unmodified official binary talks to the backend, the free mode stays
the same as when you use Freebuff by hand.

- One ACP session = one `freebuff --cwd <cwd> --trust-agents` process. The
  process starts on the first prompt, not on `session/new`, so host provider
  checks do not launch Freebuff or use hours.
- Text and reasoning blocks become `agent_message_chunk` and `agent_thought_chunk`.
- Tool blocks become `tool_call` (with a kind such as `execute`, `edit`, `read`)
  and `tool_call_update` with the tool output when it is done.
- `session/cancel` sends Escape to the TUI.
- Each prompt reply returns ACP `usage` so T3 Code shows tokens. Freebuff 0.2.39
  does not save exact per-turn usage, so input tokens are the sum of the step
  `contextTokenCount` values in `log.jsonl`, and output tokens are estimated
  from generated text, reasoning and tool inputs (about 4 characters per token).
- The reasoning picker in T3 Code comes from an ACP `thought_level` option. Before
  a prompt, the adapter sends `/reasoning` to Freebuff, moves to the chosen level
  and saves it, then closes the picker. If the current Freebuff model does not
  offer that level, the prompt returns a clear error.
- `--trust-agents` loads `.agents` files and `mcp.json` without the TUI question
  (set `FREEBUFF_ACP_TRUST_AGENTS=0` to turn this off).

## Install

```bash
git clone https://github.com/nikiz8485/freebuff-acp.git
cd freebuff-acp
npm install         # includes node-pty for Windows
npm link            # installs the `freebuff-acp` command
freebuff            # make sure the CLI is installed and logged in
```

Or run it directly with `node /path/to/freebuff-acp/src/cli.mjs`.

On Windows, run `npm run install:t3` to add Freebuff to T3 Code's settings
(`%USERPROFILE%\\.t3\\userdata\\settings.json`). It uses the absolute Node
executable and `src\\cli.mjs`, because T3 Code cannot launch `.cmd` shims
directly. The installer backs up the old settings and leaves other providers
alone. Then open **Settings → Providers** and select **Freebuff**.

### Host configuration

| Host | How to add it |
| --- | --- |
| T3 Code | Run `npm run install:t3`, or add a local ACP agent with command `freebuff-acp` (no arguments) and let T3 Code start `node /path/to/freebuff-acp/src/cli.mjs` on Windows. |
| Orca | Register an ACP agent with command `freebuff-acp` (Orca already has an entry named `freebuff --acp`). |
| Zed | Use an external agent / ACP server entry with command `freebuff-acp`. |
| Agent of Empires | Point the ACP plugin at `freebuff-acp`. |

The host must be able to run a Node.js program. The working directory the host
sends in `session/new` is the project folder Freebuff works in.

## Supported ACP surface (v1)

| Method | Supported |
| --- | --- |
| `initialize` | Yes, protocol version 1, `loadSession: false`, text prompts only |
| `session/new` | Yes, spawns a new `freebuff` process |
| `session/prompt` | Yes, result `end_turn`, `cancelled` or `refusal`, with approximate `usage` |
| `session/cancel` | Yes (notification) |
| `session/set_config_option` | Yes, for `reasoning_effort` (values: `minimal`, `low`, `high`, `max`) |
| `session/update` (from agent) | `agent_message_chunk`, `agent_thought_chunk`, `tool_call`, `tool_call_update` |
| `session/set_mode`, `session/load`, `authenticate` | Not supported |
| Host MCP servers | Ignored (Freebuff loads its own `mcp.json`) |
| Permission requests | Not sent; the TUI decides about tool use itself |

## Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `FREEBUFF_ACP_BIN` | `freebuff` (`freebuff.exe` in the config dir on Windows) | Freebuff executable to start |
| `FREEBUFF_ACP_CONFIG_DIR` | `~/.config/manicode` | Freebuff config directory (chats are read from here) |
| `FREEBUFF_ACP_TRUST_AGENTS` | `1` | Set to `0` to omit `--trust-agents` |
| `FREEBUFF_ACP_POLL_MS` | `200` | Transcript polling interval |
| `FREEBUFF_ACP_IDLE_MS` | `120000` | End a turn after this long without activity |
| `FREEBUFF_ACP_READY_TIMEOUT_MS` | `45000` | How long to wait for the TUI to become ready |
| `FREEBUFF_ACP_DEBUG` | unset | Print debug logs to stderr |

## Tests

```bash
npm test                         # unit tests for transcript diffing, log parsing and JSON-RPC
node test/live-smoke.mjs /path/to/project "Reply with exactly: ACP_OK"
```

The live smoke test uses your Freebuff account. It sends one prompt through
`freebuff-acp` and checks that `ACP_OK` comes back with `stopReason: end_turn`.

Verified live on Linux with `freebuff` 0.2.39: one-shot prompt, a prompt with a
terminal tool call (`tool_call` execute → `tool_call_update` completed), a second
prompt in the same session, and `session/cancel` (stop reason `cancelled`).
Verified live on Windows with `freebuff` 0.2.39 via `node-pty`.

## Limits

- Linux and macOS use `script(1)`; Windows uses `node-pty` with ConPTY.
- Text prompts only; images are not sent to the TUI.
- The bridge reads the same chat files that the TUI writes. If Freebuff changes
  the transcript format, `src/transcript.mjs` and `src/log-watcher.mjs` need an update.
- Only detected refusal errors in `log.jsonl` end a turn early; other failures
  end via the idle timeout or when the process exits.
- An editor-spawned TUI uses your normal interactive Freebuff login and free
  hours. It is not a separate account or plan.
- Not affiliated with CodebuffAI. If an official `freebuff --acp` ships, use that.

## Related projects

| Repository | Topic |
| --- | --- |
| [freebuff-ai-bridge](https://github.com/nikiz8485/freebuff-ai-bridge) | MCP bridge from Freebuff to other AIs |
| [freebuff-doctor](https://github.com/nikiz8485/freebuff-doctor) | Check and repair Freebuff MCP configs |
| [freebuff-skills](https://github.com/nikiz8485/freebuff-skills) | List, check and flatten Freebuff skills |
| [freebuff-auto-mode](https://github.com/nikiz8485/freebuff-auto-mode) | Rule engine plus AI reviewer for risky actions |
| [freebuff-clean](https://github.com/nikiz8485/freebuff-clean) | Keeps terminal queries out of the shell prompt |
| **freebuff-acp** (this one) | Agent Client Protocol server for Freebuff |
| [freebuff-herdr](https://github.com/nikiz8485/freebuff-herdr) | Herdr state and session reporting for Freebuff |
| [freebuff-sandbox](https://github.com/nikiz8485/freebuff-sandbox) | Isolated project copy for risky Freebuff experiments |

## License

MIT – see [LICENSE](LICENSE).
