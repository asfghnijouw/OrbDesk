const { app, BrowserWindow, ipcMain, clipboard, net: electronNet } = require("electron");
const fs = require("node:fs/promises");
const path = require("node:path");
const net = require("node:net");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);
const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
const { GameProcessManager } = require("./games.cjs");

let window;
let connection;
let generation = 0;
let stopping;
let starting;
const messages = [];
const view = { phase: "idle", error: null, current: null, done: 0, total: 0, progress: 0, activeTasks: [], concurrency: 3 };

function update(change) {
  Object.assign(view, change);
  if (window && !window.isDestroyed()) window.webContents.send("desk:view", view);
}
function log(message, level = "info") {
  const item = { time: Date.now(), message: String(message).slice(0, 1500), level };
  messages.push(item);
  if (messages.length > 400) messages.shift();
  if (window && !window.isDestroyed()) window.webContents.send("desk:log", item);
}
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const gameManager = new GameProcessManager({
  log: (message, level) => log(message, level),
  fetch: (url, init) => electronNet.fetch(url, init),
});

async function targets(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json`, {
      signal: AbortSignal.timeout(2000), redirect: "error"
    });
    const entries = await response.json();
    if (!Array.isArray(entries)) return null;
    return entries.find(entry => {
      try {
        const page = new URL(entry.url);
        const socket = new URL(entry.webSocketDebuggerUrl);
        return entry.type === "page" && page.protocol === "https:" &&
          page.hostname === "discord.com" && /^\/(app|channels)(\/|$)/.test(page.pathname) &&
          socket.protocol === "ws:" && socket.hostname === "127.0.0.1" && Number(socket.port) === port;
      } catch { return false; }
    }) || null;
  } catch { return null; }
}

async function executable() {
  const powershell = path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const result = await run(powershell, ["-NoProfile", "-NonInteractive", "-Command",
      "Get-Process -Name Discord,DiscordPTB,DiscordCanary -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path"
    ], { windowsHide: true, timeout: 10000 });
    const candidate = result.stdout.trim();
    if (candidate && /^Discord(?:PTB|Canary)?\.exe$/i.test(path.basename(candidate))) {
      await fs.access(candidate);
      return candidate;
    }
  } catch { /* Fall back to installed desktop branches. */ }
  for (const branch of ["Discord", "DiscordPTB", "DiscordCanary"]) {
    const directory = path.join(process.env.LOCALAPPDATA || "", branch);
    try {
      const versions = (await fs.readdir(directory)).filter(name => /^app-\d+(\.\d+)*$/.test(name));
      versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      for (const version of versions) {
        const candidate = path.join(directory, version, `${branch}.exe`);
        try { await fs.access(candidate); return candidate; } catch { /* Try the next build. */ }
      }
    } catch { /* Try the next installed branch. */ }
  }
  throw new Error("Настольный Discord не найден.");
}

function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close(error => error ? reject(error) : resolve(port));
    });
  });
}

class DesktopConnection {
  constructor(target) {
    this.socket = new WebSocket(target.webSocketDebuggerUrl);
    this.sequence = 0;
    this.pending = new Map();
    this.initializing = true;
    this.engineInjected = false;
    this.socket.addEventListener("message", event => this.receive(event.data));
    this.socket.addEventListener("close", () => {
      for (const request of this.pending.values()) {
        clearTimeout(request.timer);
        request.reject(new Error("Discord отключился."));
      }
      this.pending.clear();
      if (connection === this) {
        connection = null;
        if (this.initializing) {
          update({ phase: "connecting", detail: "Discord перезапускает окно. Ожидаю загрузки…" });
        } else {
          update({ phase: "error", current: null, error: "Соединение с Discord закрыто. Подключись повторно." });
          log("Соединение с Discord закрыто. Можно подключиться повторно.", "warn");
        }
      }
    });
  }
  async ready() {
    if (this.socket.readyState === WebSocket.OPEN) return;
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("Истекло время подключения.")), 10000);
      this.socket.addEventListener("open", () => { clearTimeout(timer); resolve(); }, { once: true });
      this.socket.addEventListener("error", () => { clearTimeout(timer); reject(new Error("Ошибка локального WebSocket.")); }, { once: true });
    });
  }
  call(method, params = {}) {
    if (this.socket.readyState !== WebSocket.OPEN) return Promise.reject(new Error("Нет подключения к Discord."));
    const id = ++this.sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Таймаут ${method}`)); }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      try { this.socket.send(JSON.stringify({ id, method, params })); }
      catch (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
    });
  }
  receive(data) {
    let message;
    try { message = JSON.parse(data); } catch { return; }
    const request = this.pending.get(message.id);
    if (request) {
      this.pending.delete(message.id);
      clearTimeout(request.timer);
      if (message.error) request.reject(new Error(message.error.message));
      else request.resolve(message.result);
      return;
    }
    if (connection !== this) return;
    if (message.method !== "Runtime.consoleAPICalled") return;
    for (const argument of message.params?.args || []) {
      if (typeof argument.value !== "string" || !argument.value.startsWith("ORBDESK_EVENT ")) continue;
      try {
        const event = JSON.parse(argument.value.slice(14));
        if (event.message) log(event.message, event.level);
        if (event.view) update(event.view);
        if (event.game) gameManager.handle(event.game);
      } catch { /* Ignore unrelated console messages. */ }
    }
  }
  async evaluate(expression) {
    const result = await this.call("Runtime.evaluate", { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.text || "Ошибка выполнения в Discord.");
    return result.result?.value;
  }
  close() { this.socket.close(); }
}

async function stop() {
  generation++;
  const previous = connection;
  connection = null;
  gameManager.killAll();
  if (previous) {
    try { await previous.evaluate("window.__orbDeskEngine?.stop()"); }
    catch (error) { log(error.message, "warn"); }
    previous.close();
  }
  update({ phase: "idle", detail: null, error: null, current: null, progress: 0 });
}

async function initializeEngine(port, cancelled) {
  const source = await fs.readFile(path.join(__dirname, "engine.js"), "utf8");
  const deadline = Date.now() + 180000;
  while (Date.now() < deadline && !cancelled()) {
    let client = connection;
    let snapshot;
    try {
      if (!client || client.socket.readyState !== WebSocket.OPEN) {
        const target = await targets(port);
        if (cancelled()) return;
        if (!target) {
          update({ phase: "connecting", detail: "Ожидаю загрузки Discord и входа в аккаунт…" });
          await delay(1000);
          continue;
        }
        client = new DesktopConnection(target);
        connection = client;
        await client.ready();
        await client.call("Runtime.enable");
      }
      if (cancelled()) return;
      const hasWebpack = await client.evaluate("typeof webpackChunkdiscord_app !== 'undefined'");
      if (hasWebpack && !client.engineInjected) {
        await client.evaluate(source);
        client.engineInjected = true;
      }
      if (client.engineInjected) snapshot = await client.evaluate("window.__orbDeskEngine?.status?.()");
      if (!snapshot) client.engineInjected = false;
    } catch (error) {
      if (cancelled()) return;
      if (connection === client) connection = null;
      try { client?.close(); } catch { /* A reloading renderer may already be gone. */ }
      update({ phase: "connecting", detail: "Discord обновляет окно. Повторяю подключение…" });
      await delay(1000);
      continue;
    }
    if (snapshot?.phase === "error") throw new Error(snapshot.error || "Движок квестов не запустился.");
    if (snapshot?.phase === "running") {
      client.initializing = false;
      return;
    }
    update({ phase: "connecting", detail: snapshot?.detail || "Ожидаю полной загрузки Discord…" });
    await delay(1000);
  }
  if (!cancelled()) throw new Error("Discord не завершил загрузку за 3 минуты. Проверь вход в аккаунт и подключение к сети.");
}

async function start() {
  if (["connecting", "running"].includes(view.phase)) return;
  await stop();
  const attempt = generation;
  const cancelled = () => attempt !== generation;
  update({ phase: "connecting", detail: "Подготавливаю подключение к Discord…", error: null, done: 0, total: 0, startedAt: Date.now() });
  // Prefetch the game catalogue (~13 MB) while Discord connects, so the first
  // quest does not have to wait for it and a slow network is not mistaken for
  // "game not in catalogue".
  gameManager.loadDetectable().catch(() => {});
  try {
    const remembered = path.join(app.getPath("userData"), "port.json");
    let port = 9222;
    try { port = JSON.parse(await fs.readFile(remembered, "utf8")).port; } catch { /* First run. */ }
    let target = await targets(port);
    if (cancelled()) return;
    if (!target) {
      const binary = await executable();
      if (cancelled()) return;
      port = await freePort();
      if (cancelled()) return;
      update({ detail: "Перезапускаю Discord. Дождись загрузки клиента и входа в аккаунт." });
      log("Перезапускаю Discord для локального подключения.");
      try { await run(path.join(system, "taskkill.exe"), ["/F", "/IM", path.basename(binary), "/T"], { windowsHide: true, timeout: 10000 }); }
      catch { /* A closed Discord does not need termination. */ }
      if (cancelled()) return;
      const child = spawn(binary, [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1"], { detached: true, stdio: "ignore", windowsHide: true });
      child.on("error", error => log(error.message, "error"));
      child.unref();
      const deadline = Date.now() + 90000;
      while (!target && Date.now() < deadline && !cancelled()) {
        await delay(1500);
        target = await targets(port);
      }
      if (cancelled()) return;
      if (!target) throw new Error("Discord не открыл локальный порт. Проверь, что клиент загрузился и аккаунт авторизован.");
      await fs.mkdir(path.dirname(remembered), { recursive: true });
      await fs.writeFile(remembered, JSON.stringify({ port }));
    }
    if (cancelled()) return;
    await initializeEngine(port, cancelled);
    if (cancelled()) return;
    log("Подключение и запуск движка подтверждены.", "success");
  } catch (error) {
    if (cancelled()) return;
    await stop();
    update({ phase: "error", error: error.message });
    if (messages.at(-1)?.message !== error.message) log(error.message, "error");
  }
}

function handle(channel, callback) {
  ipcMain.handle(channel, (event, ...args) => {
    if (!window || event.sender !== window.webContents || event.senderFrame !== window.webContents.mainFrame) throw new Error("Недопустимый отправитель IPC.");
    return callback(...args);
  });
}
handle("desk:snapshot", () => ({ view, messages, version: require("../package.json").version }));
handle("desk:start", () => {
  if (!starting) starting = start().finally(() => { starting = null; });
});
handle("desk:stop", () => stop());
handle("desk:setConcurrency", async (event, n) => {
  const v = Math.max(1, Math.min(10, Number(n) || 3));
  view.concurrency = v;
  if (connection) try { await connection.evaluate("window.__orbDeskConcurrency=" + v + "; window.__orbDeskEngine?.setConcurrency?.(" + v + ")"); } catch {}
  update({ concurrency: v });
  return v;
});
handle("desk:skip", async (event, questId) => { if (questId) await connection.evaluate("window.__orbDeskEngine?.skip(" + JSON.stringify(String(questId)) + ")"); else await connection.evaluate("window.__orbDeskEngine?.skip()"); });
handle("desk:copy", text => clipboard.writeText(String(text).slice(0, 1000000)));
handle("desk:minimize", () => window?.minimize());
handle("desk:close", () => window?.close());

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.whenReady().then(() => {
    window = new BrowserWindow({ width: 1040, height: 850, minWidth: 860, minHeight: 720, frame: false, title: "OrbDesk", backgroundColor: "#090b12", webPreferences: { preload: path.join(__dirname, "preload.cjs"), sandbox: true, contextIsolation: true, nodeIntegration: false } });
    window.setMenuBarVisibility(false);
    window.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
    window.webContents.on("will-navigate", event => event.preventDefault());
    window.loadFile(path.join(__dirname, "ui", "index.html"));
  });
  app.on("second-instance", () => { window?.restore(); window?.focus(); });
  app.on("window-all-closed", () => app.quit());
  app.on("before-quit", event => {
    gameManager.killAll();
    if (!connection || stopping) return;
    event.preventDefault();
    stopping = stop().finally(() => app.quit());
  });
}
