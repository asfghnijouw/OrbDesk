const fs = require("node:fs");
const path = require("node:path");

const DATA_DIR = process.env.ORBDESK_DATA_DIR || path.join(process.cwd(), "data");
const CONFIG_PATH = process.env.ORBDESK_CONFIG || path.join(DATA_DIR, "config.json");

const defaults = {
  telegramBotToken: process.env.TELEGRAM_BOT_TOKEN || "",
  telegramChatId: process.env.TELEGRAM_CHAT_ID || "",
  discordPort: 9222,
  dataDir: DATA_DIR,
  logFile: path.join(DATA_DIR, "orbdesk.log"),
  portFile: path.join(DATA_DIR, "port.json"),
  // How often to poll for quests when idle (ms)
  pollIntervalMs: 20000,
  // Discord startup timeout (ms)
  startupTimeoutMs: 180000,
};

function load() {
  let fileConfig = {};
  try {
    fileConfig = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  } catch {
    // No config file, use defaults/env.
  }
  const config = { ...defaults, ...fileConfig };
  // Env vars override file config for secrets.
  if (process.env.TELEGRAM_BOT_TOKEN) config.telegramBotToken = process.env.TELEGRAM_BOT_TOKEN;
  if (process.env.TELEGRAM_CHAT_ID) config.telegramChatId = process.env.TELEGRAM_CHAT_ID;
  if (process.env.DISCORD_DEBUG_PORT) config.discordPort = Number(process.env.DISCORD_DEBUG_PORT);
  if (process.env.ORBDESK_DATA_DIR) {
    config.dataDir = process.env.ORBDESK_DATA_DIR;
    config.logFile = config.logFile === defaults.logFile ? path.join(config.dataDir, "orbdesk.log") : config.logFile;
    config.portFile = config.portFile === defaults.portFile ? path.join(config.dataDir, "port.json") : config.portFile;
  }
  return config;
}

function ensureDataDir(config) {
  fs.mkdirSync(config.dataDir, { recursive: true });
}

function savePort(config, port) {
  fs.mkdirSync(path.dirname(config.portFile), { recursive: true });
  fs.writeFileSync(config.portFile, JSON.stringify({ port }));
}

function loadPort(config) {
  try {
    return JSON.parse(fs.readFileSync(config.portFile, "utf8")).port;
  } catch {
    return config.discordPort || 9222;
  }
}

module.exports = { load, ensureDataDir, savePort, loadPort, CONFIG_PATH, DATA_DIR };
