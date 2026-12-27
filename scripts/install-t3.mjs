#!/usr/bin/env node
// Adds Freebuff as a local ACP provider in T3 Code's settings.json.
// Usage: node scripts/install-t3.mjs [--settings <path>] [--dry-run] [--force]
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
const cliPath = path.join(root, "src", "cli.mjs");
const INSTANCE_ID = "freebuff-acp";

function parseArgs(argv) {
  const options = { dryRun: false, force: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--dry-run") options.dryRun = true;
    else if (arg === "--force") options.force = true;
    else if (arg === "--settings") options.settings = argv[++i];
    else if (arg === "--id") options.id = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function defaultSettingsPath() {
  // T3 Code keeps server settings in <t3-home>/userdata/settings.json.
  const base = process.env.T3CODE_HOME || path.join(os.homedir(), ".t3");
  return path.join(base, "userdata", "settings.json");
}

function freebuffEnvironment() {
  const env = [];
  const exe = process.env.FREEBUFF_ACP_BIN;
  if (exe) {
    env.push({ name: "FREEBUFF_ACP_BIN", value: exe, sensitive: false });
    return env;
  }
  if (process.platform === "win32") {
    const configDir =
      process.env.FREEBUFF_ACP_CONFIG_DIR ||
      process.env.FREEBUFF_CONFIG_DIR ||
      path.join(os.homedir(), ".config", "manicode");
    const resolved = path.join(configDir, "freebuff.exe");
    if (fs.existsSync(resolved)) {
      env.push({ name: "FREEBUFF_ACP_BIN", value: resolved, sensitive: false });
    }
  }
  return env;
}

export function buildInstance() {
  const environment = freebuffEnvironment();
  return {
    driver: "acpRegistry",
    enabled: true,
    displayName: "Freebuff",
    config: {
      source: "local",
      commandPath: process.execPath,
      commandArgs: [cliPath],
    },
    ...(environment.length > 0 ? { environment } : {}),
  };
}

function isExistingFreebuff(instance) {
  return (
    instance &&
    instance.driver === "acpRegistry" &&
    instance.displayName === "Freebuff" &&
    instance.config?.source === "local" &&
    Array.isArray(instance.config?.commandArgs) &&
    instance.config.commandArgs.some((arg) => String(arg).endsWith(path.join("src", "cli.mjs")))
  );
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const settingsPath = path.resolve(options.settings || defaultSettingsPath());
  const id = options.id || INSTANCE_ID;

  let settings = {};
  if (fs.existsSync(settingsPath)) {
    const raw = fs.readFileSync(settingsPath, "utf8").trim();
    if (raw) {
      try {
        settings = JSON.parse(raw);
      } catch (error) {
        throw new Error(`T3 settings is not valid JSON; refusing to edit it: ${settingsPath}\n${error.message}`);
      }
    }
    if (!settings || typeof settings !== "object" || Array.isArray(settings)) {
      throw new Error(`T3 settings is not a JSON object; refusing to edit it: ${settingsPath}`);
    }
  }

  const instances = settings.providerInstances ?? {};
  if (typeof instances !== "object" || Array.isArray(instances)) {
    throw new Error("T3 settings has a non-object providerInstances value; refusing to edit it.");
  }
  const existing = instances[id];
  if (existing !== undefined && !options.force && !isExistingFreebuff(existing)) {
    throw new Error(
      `Provider instance "${id}" already exists and does not look like this connector. ` +
        `Re-run with --id <another-id> to add a second instance, or --force to replace it.`,
    );
  }

  const instance = buildInstance();
  const before = JSON.stringify(existing);
  if (before === JSON.stringify(instance)) {
    console.log(`Freebuff provider "${id}" is already installed in ${settingsPath}`);
    return;
  }

  settings.providerInstances = { ...instances, [id]: instance };
  if (options.dryRun) {
    console.log(`Would add provider "${id}" to ${settingsPath}:`);
    console.log(JSON.stringify(instance, null, 2));
    return;
  }

  fs.mkdirSync(path.dirname(settingsPath), { recursive: true });
  if (fs.existsSync(settingsPath)) {
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const backup = `${settingsPath}.bak-${stamp}`;
    fs.copyFileSync(settingsPath, backup);
    console.log(`Backup: ${backup}`);
  }
  const tmp = `${settingsPath}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, `${JSON.stringify(settings, null, 2)}\n`, "utf8");
  fs.renameSync(tmp, settingsPath);
  console.log(`Installed Freebuff provider "${id}" in ${settingsPath}`);
  console.log("T3 Code reads settings.json when it is saved. Open Settings -> Providers and refresh if needed.");
}

if (path.resolve(process.argv[1] || "") === fileURLToPath(import.meta.url)) {
  try {
    main();
  } catch (error) {
    console.error(`install-t3: ${error.message}`);
    process.exit(1);
  }
}
