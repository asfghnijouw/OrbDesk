#!/usr/bin/env node
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const http = require("node:http");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);

const { load, ensureDataDir, savePort, loadPort } = require("./config");
const { createLogger } = require("./logger");
const { createTelegram } = require("./telegram");
const { DesktopConnection } = require("./cdp");
const { freePort, targets, findExecutable, killDiscord, launchDiscord } = require("./discord");
const { GameProcessManager } = require("./games.cjs");

const config = load();
ensureDataDir(config);
const logger = createLogger(config);
const telegram = createTelegram(config, logger);
const gameManager = new GameProcessManager({ log: (message, level) => pushMessage(message, level) });

let connection = null;
let generation = 0;
let shuttingDown = false;

// ── Views & logs ──
const view = {
  phase: "idle",
  error: null,
  current: null,
  done: 0,
  total: 0,
  progress: 0,
  seconds: 0,
  activeTasks: [],
  concurrency: 3,
};
const messages = [];
const MAX_MESSAGES = 400;

function pushMessage(message, level = "info") {
  const item = { time: Date.now(), message: String(message).slice(0, 1500), level };
  messages.push(item);
  if (messages.length > MAX_MESSAGES) messages.shift();
  logger[level === "success" ? "success" : level === "warn" ? "warn" : level === "error" ? "error" : "info"](item.message);
}

function updateView(change) {
  Object.assign(view, change);
}

function cancelled() {
  return connection && connection !== generation;
}

// ── Telegram helpers ──
async function sendCaptcha(questName, detail) {
  await telegram.notifyCaptcha(questName, detail);
}

async function sendCompleted(questName) {
  await telegram.notifyQuestCompleted(questName, view.done);
}

async function sendError(msg, context) {
  await telegram.notifyError(msg, context);
}

async function sendStarted() {
  await telegram.notifyStarted();
}

async function sendStopped(reason) {
  await telegram.notifyStopped(reason);
}


// ── Engine event handling ──
async function handleEngineEvent(event) {
  if (event.view) {
    updateView(event.view);
    // If quest progress changed and we hit done, notify
    if (event.view.done && typeof event.view.done === "number") {
      await sendCompleted(String(event.view.current || "Квест"));
    }
  }

  if (event.message) {
    const level = event.level || "info";
    pushMessage(event.message, level);

    // Telegram notifications based on message content
    const msg = String(event.message);
    if (level === "success" && /Награда получена/.test(msg)) {
      // Extract quest name - simple approach
      const name = msg.replace(/^Награда получена\s*[—-]\s*/, "").trim() || "Квест";
      await sendCompleted(name);
    }
    if (level === "warn" && /CAPTCHA|ручного получения награды/i.test(msg)) {
      const now = Date.now();
      if (now - (lastCaptchaNotifyAt || 0) > 30000) {
        lastCaptchaNotifyAt = now;
        const name = view.current || "Квест";
        await sendCaptcha(name, msg);
      }
    }
  }
}

let lastCaptchaNotifyAt = 0;

// ── Core engine integration ──
async function injectEngine(client) {
  // Read and evaluate engine.js in the page context
  const engineSource = await fs.readFile(path.join(__dirname, "engine.js"), "utf8");

  // Check if webpack is available (Discord app needs it)
  const hasWebpack = await client.evaluate("typeof webpackChunkdiscord_app !== 'undefined'");
  if (!hasWebpack) {
    // In headless mode without webpack, the original engine won't work.
    // We'll emit a warning and return false.
    pushMessage("Внимание: webpackChunkdiscord_app не найден. Квесты могут не обрабатываться.", "warn");
    return false;
  }

  if (!client.engineInjected) {
    await client.evaluate(engineSource, { awaitPromise: true });
    client.engineInjected = true;
  }

  // Now listen for ORBDESK_EVENT console messages
  client.on("event", (message) => {
    if (message.method !== "Runtime.consoleAPICalled") return;
    for (const arg of message.params?.args || []) {
      if (arg.type === "string" && arg.value?.startsWith("ORBDESK_EVENT ")) {
        try {
          const event = JSON.parse(arg.value.slice(14));
          handleEngineEvent(event);
          if (event.game) gameManager.handle(event.game);
        } catch { /* ignore malformed */ }
      }
    }
  });

  return true;
}

// ── Initialize engine connection ──
async function initializeEngine(port, cancelled) {
  let client = connection;
  let attempts = 0;

  while (!cancelled() && Date.now() < (config.startupTimeoutMs || 180000) + Date.now()) {
    attempts += 1;

    // Ensure we have a client with open socket
    if (!client || client.disposed || client.socket.readyState !== WebSocket.OPEN) {
      const target = await targets(port);
      if (cancelled()) return;
      if (!target) {
        // No target yet, wait and retry
        updateView({ phase: "connecting", detail: "Ожидаю загрузку Discord и входа в аккаунт…" });
        await new Promise((r) => setTimeout(r, 2000));
        continue;
      }
      if (connection === client) connection = null;
      client = new DesktopConnection(target.webSocketDebuggerUrl);
      await client.ready();
      connection = client;
      logger.info(`Подключился к Discord via WebSocket: ${target.webSocketDebuggerUrl}`);
    }

    // Try to inject engine
    if (client.engineInjected !== true) {
      const ok = await injectEngine(client);
      if (!ok) {
        // Without webpack, we can't run engine. Keep waiting for it to appear.
        await new Promise((r) => setTimeout(r, 5000));
        continue;
      }
    }

    // Check engine status
    let snapshot;
    try {
      snapshot = await client.evaluate("window.__orbDeskEngine?.status?.() || { phase: 'missing', error: 'Движок не инициализирован.' }");
    } catch (e) {
      if (cancelled()) return;
      // Context loss - likely Discord reloaded page
      if (/context/i.test(e.message || "")) {
        if (connection === client) connection = null;
        client.close();
        client = null;
        continue; // retry outer loop
      }
      throw e;
    }

    if (cancelled()) return;

    if (snapshot?.phase === "error") {
      throw new Error(snapshot.error || "Движок квестов вернул ошибку.");
    }

    if (snapshot?.phase === "running") {
      updateView({ phase: "running", error: null, current: null });
      logger.info("Движок квестов запущен и работает.");
      return; // Engine is running, caller will then monitor events
    }

    // Not yet running, wait and retry
    if (snapshot?.detail) updateView({ detail: snapshot.detail });
    await new Promise((r) => setTimeout(r, 2000));
  }

  throw new Error("Не удалось запустить движок квестов в отведенное время.");
}

// ── Main start loop ──
async function startSession() {
  if (shuttingDown) return;
  const currentGen = ++generation;
  shuttingDown = false;

  try {
    updateView({ phase: "connecting", detail: "Ищу запущенный Discord…" });
    pushMessage("Запуск OrbDesk...", "info");
    gameManager.loadDetectable().catch(() => {});

    let port = loadPort(config);
    let target = await targets(port);

    // If no target, launch Discord
    if (!target) {
      const binary = await findExecutable();
      port = await freePort();
      updateView({ detail: "Перезапускаю Discord. Дождись загрузки клиента и входа в аккаунт." });
      pushMessage("Перезапускаю Discord для локального подключения.");
      await killDiscord(binary.name);
      if (cancelled()) return;
      await launchDiscord(binary, port, logger);
      const deadline = Date.now() + (config.startupTimeoutMs || 180000);
      while (!target && Date.now() < deadline && !cancelled()) {
        await new Promise((r) => setTimeout(r, 1500));
        target = await targets(port);
      }
      if (cancelled()) return;
      if (!target) throw new Error("Discord не открыл локальный порт. Проверь, что клиент загрузился и аккаунт авторизован.");
      savePort(config, port);
    } else {
      pushMessage(`Найден Discord на порту ${port}.`, "info");
    }

    if (cancelled()) return;

    // Initialize engine
    await initializeEngine(port, () => cancelled());
    if (cancelled()) return;
    pushMessage("Подключение и запуск движка подтверждены.", "success");
    await sendStarted();

    // Main monitoring loop - keep running while engine is alive
    while (!cancelled()) {
      // Check if connection still alive
      if (!connection || connection.disposed || connection.socket.readyState !== WebSocket.OPEN) {
        pushMessage("Соединение с Discord потеряно. Переподключение...", "warn");
        await killDiscord("Discord"); // Kill and relaunch
        if (cancelled()) return;
        // Re-launch and re-init
        await killDiscord(findExecutable().then(b => path.basename(b)));
        if (cancelled()) return;
        port = await freePort();
        await launchDiscord(await findExecutable(), port, logger);
        await initializeEngine(port, () => cancelled());
        if (cancelled()) return;
        pushMessage("Подключение восстановлено.", "info");
        await sendStarted();
      }

      // Brief idle - the actual event handling happens via CDP listeners
      await new Promise((r) => setTimeout(r, 10000));
    }

  } catch (error) {
    if (cancelled()) return;
    const msg = error?.message || String(error);
    updateView({ phase: "error", error: msg, current: null });
    pushMessage(msg, "error");
    await sendError(msg, "start");
  } finally {
    if (!cancelled()) {
      await stopSession("main loop ended");
    }
    shuttingDown = false;
  }
}

// ── Stop session ──
async function stopSession(reason = "stopped") {
  if (connection && !connection.disposed) {
    try {
      await connection.evaluate("window.__orbDeskEngine?.stop()", { allowContextLoss: true });
    } catch { /* ignore */ }
    connection.close();
  }
  connection = null;
  gameManager.killAll();
  updateView({ phase: "idle", error: null, current: null, done: 0 });
  pushMessage(`Остановлено${reason ? `: ${reason}` : ""}.`, "info");
  await sendStopped(reason);
}

// ── Skip current quest ──
async function skipQuest(questId) {
  if (!connection) return false;
  try {
    const arg = questId ? JSON.stringify(String(questId)) : "";
    await connection.evaluate(`window.__orbDeskEngine?.skip(${arg})`);
    pushMessage(questId ? `Пропуск квеста` : "Пропуск текущего квеста...", "info");
    return true;
  } catch (e) {
    pushMessage(`Не удалось пропустить: ${e.message}`, "warn");
    return false;
  }
}

async function setConcurrency(n) {
  const value = Math.max(1, Math.min(10, Number(n) || 3));
  view.concurrency = value;
  if (connection) {
    try {
      await connection.evaluate(`window.__orbDeskConcurrency = ${value}; window.__orbDeskEngine?.setConcurrency?.(${value})`);
    } catch { /* ignore */ }
  }
  return value;
}

// ── HTTP control API ──
function startHttpServer() {
  const port = Number(process.env.ORBDESK_HTTP_PORT || 0);
  if (!port) return null;

  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, `http://${req.headers.host || "127.0.0.1"}`);
    res.setHeader("Content-Type", "application/json; charset=utf-8");
    try {
      if (req.method === "GET" && url.pathname === "/status") {
        res.end(JSON.stringify({ view, telegram: { enabled: telegram.enabled } }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/start") {
        startSession().catch(() => {});
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/stop") {
        await stopSession("http");
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/skip") {
        let body = {};
        try { body = JSON.parse(await readBody(req) || "{}"); } catch { /* ignore */ }
        const ok = await skipQuest(body.questId || body.id || null);
        res.end(JSON.stringify({ ok }));
        return;
      }
      if (req.method === "POST" && url.pathname === "/concurrency") {
        let body = {};
        try { body = JSON.parse(await readBody(req) || "{}"); } catch { /* ignore */ }
        const value = await setConcurrency(body.concurrency ?? body.value ?? body.n ?? 3);
        res.end(JSON.stringify({ ok: true, concurrency: value }));
        return;
      }
      if (req.method === "GET" && url.pathname === "/health") {
        res.end(JSON.stringify({ ok: true, phase: view.phase }));
        return;
      }
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not_found" }));
    } catch (e) {
      res.statusCode = 500;
      res.end(JSON.stringify({ error: e.message || String(e) }));
    }
  });

  server.listen(port, "127.0.0.1", () => {
    logger.info(`HTTP API слушает на http://127.0.0.1:${port}`);
  });
  return server;
}

// ── Entry point ──
async function main() {
  logger.info("OrbDesk Node.js server starting...");
  if (!config.telegramBotToken || !config.telegramChatId) {
    logger.warn("Telegram config missing. Set TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID.");
  }

  const server = startHttpServer();
  logger.info("HTTP API готов. POST /start /stop /skip /status /health");

  process.on("SIGINT", async () => { shuttingDown = true; await stopSession("SIGINT"); process.exit(0); });
  process.on("SIGTERM", async () => { shuttingDown = true; await stopSession("SIGTERM"); process.exit(0); });
  process.on("unhandledRejection", (err) => logger.error(`Unhandled rejection: ${err?.stack || err}`));
  process.on("uncaughtException", (err) => logger.error(`Uncaught exception: ${err?.stack || err}`));

  await startSession().catch((err) => {
    logger.error(`Fatal start error: ${err?.stack || err}`);
    process.exit(1);
  });

  return server;
}

module.exports = {
  main,
  startSession,
  stopSession,
  skipQuest,
  setConcurrency,
  startHttpServer,
  handleEngineEvent,
  getView: () => ({ ...view }),
  getMessages: () => messages.slice(),
};

if (require.main === module) {
  main();
}
