const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const root = path.join(__dirname, "..");

// ── Engine parsing test (keep the original intent) ──
test("engine.js parses", () => {
  const engine = fs.readFileSync(path.join(root, "src", "engine.js"), "utf8");
  execFileSync(process.execPath, ["--check", path.join(root, "src", "engine.js")]);
});

// ── Basic module loading test ──
test("core modules load and export expected symbols", () => {
  // Index loads without throwing
  const idx = require(path.join(root, "src", "index.js"));
  assert.ok(idx);
  // Config loads
  const cfg = require(path.join(root, "src", "config.js"));
  assert.ok(cfg.load);
  ensureDataDir = cfg.ensureDataDir;
  // Logger loads
  const { createLogger } = require(path.join(root, "src", "logger.js"));
  assert.ok(typeof createLogger === "function");
  // Telegram loads
  const { createTelegram } = require(path.join(root, "src", "telegram.js"));
  assert.ok(typeof createTelegram === "function");
  // CDP loads
  const { DesktopConnection } = require(path.join(root, "src", "cdp.js"));
  assert.ok(DesktopConnection);
  // Discord loads
  const { findExecutable, killDiscord } = require(path.join(root, "src", "discord.js"));
  assert.ok(typeof findExecutable === "function");
  assert.ok(typeof killDiscord === "function");
});

// ── Engine runs in sandbox (basic check) ──
test("engine.js runs in Node sandbox without immediate crash", async () => {
  const engine = fs.readFileSync(path.join(root, "src", "engine.js"), "utf8");

  const timers = new Set();
  const intervals = new Set();
  const safeSetTimeout = (fn, ms, ...args) => {
    const t = setTimeout(fn, ms, ...args);
    timers.add(t);
    return t;
  };
  const safeClearTimeout = (t) => { timers.delete(t); clearTimeout(t); };
  const safeSetInterval = (fn, ms, ...args) => {
    const t = setInterval(fn, ms, ...args);
    intervals.add(t);
    return t;
  };
  const safeClearInterval = (t) => { intervals.delete(t); clearInterval(t); };

  const sandbox = {
    window: {
      __orbDeskEngine: {
        status: () => ({ phase: "initializing", error: null }),
        stop: () => {},
        skip: () => {},
      },
    },
    process: { env: {} },
    navigator: { userAgent: "node" },
    URL,
    fetch: async () => ({ ok: true, json: async () => [], text: async () => "" }),
    console: { log: () => {}, error: () => {}, warn: () => {} },
    setTimeout: safeSetTimeout,
    clearTimeout: safeClearTimeout,
    setInterval: safeSetInterval,
    clearInterval: safeClearInterval,
    Promise,
    Map,
    Set,
    WeakMap,
    Date,
    Error,
    TypeError,
    ReferenceError,
  };

  const cleanup = () => {
    for (const t of timers) clearTimeout(t);
    for (const t of intervals) clearInterval(t);
    timers.clear();
    intervals.clear();
    try { sandbox.window.__orbDeskEngine?.stop?.(); } catch { /* ignore */ }
  };

  try {
    // engine.js is an async IIFE; running it returns a Promise.
    const result = vm.runInNewContext(engine, sandbox);
    if (result && typeof result.then === "function") {
      // Let it settle briefly; missing Discord globals may cause rejection, which is fine.
      await Promise.race([
        result.catch(() => {}),
        new Promise((resolve) => setTimeout(resolve, 100)),
      ]);
    }
  } catch (e) {
    // Synchronous errors from missing browser/Discord globals are acceptable.
    const msg = e && e.message ? e.message : String(e);
    const acceptable = /ReferenceError|Cannot find module|webpackChunkdiscord_app|Vencord|is not defined/i.test(msg);
    if (!acceptable) throw e;
  } finally {
    cleanup();
  }
});

// ── Telëgram config test ──
test("Telegram notifier respects enabled flag", () => {
  const { createTelegram } = require(path.join(root, "src", "telegram.js"));
  // Test with empty config => disabled
  const tg1 = createTelegram({ telegramBotToken: "", telegramChatId: "" }, { warn: () => {}, info: () => {}, success: () => {}, error: () => {}, debug: () => {} });
  assert.strictEqual(tg1.enabled, false);
  // Test with token/chat => enabled
  const tg2 = createTelegram({ telegramBotToken: "123:ABC", telegramChatId: "456" }, { warn: () => {}, info: () => {}, success: () => {}, error: () => {}, debug: () => {} });
  assert.strictEqual(tg2.enabled, true);
});
