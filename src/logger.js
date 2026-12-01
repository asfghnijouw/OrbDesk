const fs = require("node:fs");
const path = require("node:path");

const LEVELS = { debug: 0, info: 1, success: 1, warn: 2, error: 3 };

function createLogger(config) {
  const minLevel = LEVELS[process.env.LOG_LEVEL || "info"] ?? 1;
  let stream = null;

  function ensureStream() {
    if (stream) return stream;
    try {
      fs.mkdirSync(path.dirname(config.logFile), { recursive: true });
      stream = fs.createWriteStream(config.logFile, { flags: "a" });
    } catch {
      stream = null;
    }
    return stream;
  }

  function write(level, message) {
    const lvl = LEVELS[level] ?? 1;
    if (lvl < minLevel) return;
    const time = new Date().toISOString();
    const line = `[${time}] [${level.toUpperCase()}] ${message}`;
    const consoleFn = level === "error" ? console.error : level === "warn" ? console.warn : console.log;
    consoleFn(line);
    const s = ensureStream();
    if (s) s.write(line + "\n");
  }

  return {
    debug: (msg) => write("debug", msg),
    info: (msg) => write("info", msg),
    success: (msg) => write("success", msg),
    warn: (msg) => write("warn", msg),
    error: (msg) => write("error", msg),
    close: () => { if (stream) { stream.end(); stream = null; } },
  };
}

module.exports = { createLogger };
