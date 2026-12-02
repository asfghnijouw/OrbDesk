// Real fake-game process manager (orbshacker-style).
//
// Instead of patching Discord's internal running-games store (which the client
// can detect as scripted activity), we copy a small stub executable, rename it
// to the exact process name Discord expects for a game, and launch it. Discord's
// own process scanner then detects the "game" and drives the quest progress, so
// the client itself is never modified.
//
// Multiple games can run at once: every spawn gets its own throwaway directory,
// so concurrent spawns and leftovers from earlier runs never collide.

const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const https = require("node:https");
const { spawn, execFileSync } = require("node:child_process");

const DETECTABLE_URL = "https://discord.com/api/v9/applications/detectable";
const SKIP_PATTERNS = ["_be.exe", "_eac.exe", "launcher", "unins", "crash", "report", "update", "setup", "install"];
const ROOT_DIR = path.join(os.tmpdir(), "orbdesk-games");
const SESSION_DIR = path.join(ROOT_DIR, String(process.pid));
// The catalogue is ~13 MB, so keep a copy on disk: a failed download (the very
// common "fetch failed" right after Discord restarts) can then reuse it instead
// of leaving the session without any process names.
const CACHE_FILE = path.join(ROOT_DIR, "detectable.json");
const CACHE_REFRESH = 24 * 60 * 60 * 1000;
const LOAD_COOLDOWN = 30 * 1000;
const FETCH_TIMEOUT = 45000;
const HEADERS = { "User-Agent": "Mozilla/5.0", Accept: "application/json", Referer: "https://discord.com/" };

// Last-resort download path. Node's fetch (undici) fails with a bare "fetch
// failed" behind TLS-inspecting antivirus or some VPNs, while a plain https
// request on the same machine goes through.
function httpsGet(url, headers, timeout) {
  return new Promise((resolve, reject) => {
    const request = https.get(url, { headers, timeout }, response => {
      if (response.statusCode !== 200) {
        response.resume();
        reject(new Error("HTTP " + response.statusCode));
        return;
      }
      let data = "";
      response.setEncoding("utf8");
      response.on("data", chunk => { data += chunk; });
      response.on("end", () => resolve(data));
      response.on("error", reject);
    });
    request.on("timeout", () => request.destroy(new Error("timeout")));
    request.on("error", reject);
  });
}

function sanitizeRelative(name) {
  return String(name || "")
    .replace(/\\/g, "/")
    .split("/")
    .filter(part => part && part !== "." && part !== "..")
    .join(path.sep);
}

function fallbackExe(name) {
  const base = String(name || "game").replace(/[^A-Za-z0-9 _-]/g, "").replace(/\s+/g, "").trim() || "game";
  return base + ".exe";
}

function normalizeKey(value) {
  return String(value || "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

class GameProcessManager {
  constructor(options = {}) {
    this.log = typeof options.log === "function" ? options.log : () => {};
    this.procs = new Map(); // key -> { child, dir, exeName, count }
    this.detectable = null;
    this.loading = null;
    this.loadError = null;
    this.retryAt = 0;
    this.retryCount = 0;
    this.retryTimer = null;
    this.pending = new Map(); // key -> { applicationId, name, names } awaiting the catalogue
    this.reported = new Set();
    this.index = null;
    // Electron passes net.fetch here: Chromium's network stack respects the
    // system proxy and certificate store, unlike Node's fetch.
    this.fetchImpl = typeof options.fetch === "function" ? options.fetch : null;
    this.cacheFile = options.cacheFile || CACHE_FILE;
    // Tests replace the download strategies to stay offline.
    this.downloaders = Array.isArray(options.downloaders) ? options.downloaders : null;
    this.counter = 0;
    this.orphansCleaned = false;
  }

  report(key, message, level) {
    if (this.reported.has(key)) return;
    this.reported.add(key);
    this.log(message, level);
  }

  async download() {
    const attempts = this.downloaders || [];
    const viaFetch = impl => async () => {
      const response = await impl(DETECTABLE_URL, { headers: HEADERS, signal: AbortSignal.timeout(FETCH_TIMEOUT) });
      if (!response.ok) throw new Error("HTTP " + response.status);
      return response.text();
    };
    if (!this.downloaders) {
      if (this.fetchImpl) attempts.push(["net.fetch", viaFetch(this.fetchImpl)]);
      attempts.push(["fetch", viaFetch((url, init) => fetch(url, init))]);
      attempts.push(["https", () => httpsGet(DETECTABLE_URL, HEADERS, FETCH_TIMEOUT)]);
    }

    const errors = [];
    for (const [name, attempt] of attempts) {
      try {
        const list = JSON.parse(await attempt());
        if (!Array.isArray(list)) throw new Error("unexpected payload");
        this.writeCache(list);
        return list;
      } catch (error) {
        const detail = (error && error.cause && (error.cause.code || error.cause.message)) || (error && error.message) || String(error);
        const entry = `${name}: ${detail}`;
        if (!errors.includes(entry)) errors.push(entry);
      }
    }
    throw new Error(errors.join(", "));
  }

  readCache() {
    try {
      const list = JSON.parse(fs.readFileSync(this.cacheFile, "utf8"));
      return Array.isArray(list) && list.length ? list : null;
    } catch {
      return null;
    }
  }

  writeCache(list) {
    // A tiny payload means a stub or a truncated response, not a real catalogue.
    if (!Array.isArray(list) || list.length < 100) return;
    try {
      const stat = fs.statSync(this.cacheFile);
      if (Date.now() - stat.mtimeMs < CACHE_REFRESH) return;
    } catch { /* no cache yet */ }
    try {
      const dir = path.dirname(this.cacheFile);
      const tmp = `${this.cacheFile}.tmp`;
      // Write then rename: a killed process must not leave a truncated cache.
      fs.promises.mkdir(dir, { recursive: true })
        .then(() => fs.promises.writeFile(tmp, JSON.stringify(list)))
        .then(() => fs.promises.rename(tmp, this.cacheFile))
        .catch(() => {});
    } catch { /* best effort */ }
  }

  async fetchList() {
    try {
      return await this.download();
    } catch (error) {
      // Fall back to the cached catalogue: stale process names still beat none.
      const cached = this.readCache();
      if (cached) {
        this.report("catalog-cache", `Каталог игр Discord недоступен (${error.message}) — использую сохранённый список`, "warn");
        return cached;
      }
      throw error;
    }
  }

  // Returns the catalogue, or null when it is not available yet. Failures are
  // never cached: a single network hiccup must not poison the whole session.
  loadDetectable() {
    if (this.detectable) return Promise.resolve(this.detectable);
    if (this.loading) return this.loading;
    if (this.retryAt && Date.now() < this.retryAt) return Promise.resolve(null);
    const task = (async () => {
      try {
        this.detectable = await this.fetchList();
        this.index = null;
        this.loadError = null;
        this.retryAt = 0;
        this.retryCount = 0;
        this.flushPending().catch(() => {});
        return this.detectable;
      } catch (error) {
        this.loadError = error.message;
        this.retryAt = Date.now() + LOAD_COOLDOWN;
        this.report("catalog", `Не удалось загрузить каталог игр Discord: ${error.message} — повторю позже`, "warn");
        this.scheduleRetry();
        return null;
      }
    })();
    this.loading = task.finally(() => { this.loading = null; });
    return this.loading;
  }

  scheduleRetry() {
    if (this.retryTimer) return;
    const delay = Math.min(300000, 15000 * Math.pow(2, this.retryCount++));
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.retryAt = 0;
      this.loadDetectable().catch(() => {});
    }, delay);
    if (this.retryTimer.unref) this.retryTimer.unref();
  }

  async flushPending() {
    if (!this.pending.size) return;
    for (const [key, item] of [...this.pending]) {
      if (this.procs.has(key)) { this.pending.delete(key); continue; }
      try {
        const resolved = await this.resolve(item.applicationId, item.names?.length ? item.names : item.name);
        if (!resolved.real) continue;
        this.pending.delete(key);
        await this.spawn(item.applicationId, item.name, item.names);
      } catch { /* keep it pending for the next attempt */ }
    }
  }

  win32Exes(game) {
    return (game.executables || [])
      .filter(exe => exe && exe.os === "win32" && exe.name)
      .map(exe => String(exe.name).replace(/^>/, ""))
      .filter(exeName => exeName && !SKIP_PATTERNS.some(pattern => exeName.toLowerCase().includes(pattern)));
  }

  async resolve(applicationId, names) {
    const candidates = (Array.isArray(names) ? names : [names])
      .map(value => String(value ?? "").trim())
      .filter(Boolean);
    const list = await this.loadDetectable();
    if (!list) return { exe: fallbackExe(candidates[0]), real: false, reason: "catalog" };
    const id = String(applicationId || "");
    const byId = id ? list.find(item => String(item.id) === id) : null;
    if (byId) {
      const exes = this.win32Exes(byId);
      if (exes.length) return { exe: exes[0], real: true, game: byId.name };
    }
    // Quest application ids usually point at the campaign, not at the game, so
    // fall back to every name the quest itself mentions.
    for (const name of candidates) {
      const key = normalizeKey(name);
      if (!key) continue;
      const match = list.find(item =>
        normalizeKey(item.name) === key ||
        (item.aliases || []).some(alias => normalizeKey(alias) === key)
      );
      if (!match) continue;
      const exes = this.win32Exes(match);
      if (exes.length) return { exe: exes[0], real: true, game: match.name };
    }
    // Last resort: the longest catalogue name contained in a candidate string.
    // Longest wins across all candidates: "Играйте в unbetiteltes Boxspiel on
    // Roblox" must resolve to ROBLOX, not to s&box ("...sboxspiel...").
    const index = this.nameIndex(list);
    let best = null;
    for (const name of candidates) {
      const key = normalizeKey(name);
      if (key.length < 4) continue;
      for (const entry of index) {
        if (best && entry.key.length <= best.key.length) break;
        if (key.includes(entry.key)) { best = entry; break; }
      }
    }
    if (best?.exe) return { exe: best.exe, real: true, game: best.item.name };
    // The catalogue knows the game but ships no Windows executable for it, so
    // there is nothing to launch and a shorter name must not be used instead.
    if (best) return { exe: fallbackExe(candidates[0]), real: false, reason: "noexe", game: best.item.name, hook: Boolean(best.item.hook) };
    return { exe: fallbackExe(candidates[0]), real: false, reason: "unknown" };
  }

  // Catalogue entries, longest name first, so a quest description resolves to
  // the most specific game instead of a short generic one. `exe` is null when
  // Discord knows the game but has no Windows executable to imitate.
  nameIndex(list) {
    if (this.index) return this.index;
    const entries = [];
    for (const item of list) {
      const key = normalizeKey(item.name);
      if (key.length < 4) continue;
      entries.push({ key, item, exe: this.win32Exes(item)[0] || null });
    }
    entries.sort((a, b) => b.key.length - a.key.length);
    this.index = entries;
    return entries;
  }

  async exeFor(applicationId, name) {
    return (await this.resolve(applicationId, name)).exe;
  }

  baseExe() {
    const systemRoot = process.env.SystemRoot || "C:\\Windows";
    const candidates = [
      path.join(systemRoot, "System32", "ping.exe"),
      path.join(systemRoot, "Sysnative", "ping.exe"),
    ];
    for (const candidate of candidates) {
      try {
        if (fs.existsSync(candidate)) return candidate;
      } catch { /* try next */ }
    }
    return null;
  }

  // Kill stub processes left behind by earlier sessions so they neither pile up
  // nor block files. Only touches executables living under our temp root.
  cleanupOrphans() {
    if (this.orphansCleaned) return;
    this.orphansCleaned = true;
    if (process.platform !== "win32") return;
    try {
      const script =
        "Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '*\\orbdesk-games\\*' } | " +
        "ForEach-Object { try { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue } catch {} }";
      execFileSync("powershell", ["-NoProfile", "-Command", script], { windowsHide: true, timeout: 15000 });
    } catch { /* best effort */ }
  }

  async handle(action) {
    if (!action || !action.action) return;
    try {
      if (action.action === "spawn") await this.spawn(action.applicationId, action.name, action.names);
      else if (action.action === "kill") this.kill(action.applicationId, action.name);
    } catch (error) {
      this.log(`Игра: ${error.message}`, "warn");
    }
  }

  async spawn(applicationId, name, names) {
    if (process.platform !== "win32") throw new Error("подмена игр поддерживается только на Windows");
    const key = String(applicationId || name || "game");
    const existing = this.procs.get(key);
    if (existing) {
      existing.count += 1;
      return;
    }
    this.cleanupOrphans();
    const resolved = await this.resolve(applicationId, names?.length ? names : name);
    if (!resolved.real) {
      // A made-up process name would not be detected, so skip it and let the
      // heartbeat drive progress instead of spamming fake processes.
      if (resolved.reason === "catalog") {
        // The catalogue is unavailable, not the game: retry as soon as it loads.
        this.pending.set(key, { applicationId, name, names });
        this.report("miss:" + key, `Игра «${name}»: каталог Discord недоступен, пока прогресс через heartbeat`, "warn");
      } else if (resolved.reason === "noexe") {
        const why = resolved.hook
          ? "Discord определяет её только через свой игровой SDK"
          : "в каталоге Discord нет .exe для Windows";
        this.report("miss:" + key, `«${name}» = ${resolved.game}: ${why} — процессом не подделать, прогресс через heartbeat`, "warn");
      } else {
        this.report("miss:" + key, `«${name}» нет в каталоге игр Discord (промо или мобильное приложение) — прогресс через heartbeat`, "info");
      }
      return;
    }
    const exeName = sanitizeRelative(resolved.exe);
    if (!exeName) throw new Error("не удалось определить имя процесса");
    const base = this.baseExe();
    if (!base) throw new Error("не найден базовый исполняемый файл (ping.exe)");
    // Unique directory per spawn: the process name is still just the basename,
    // but we never overwrite a file another instance is using.
    const dir = path.join(SESSION_DIR, String(++this.counter));
    const exePath = path.join(dir, exeName);
    fs.mkdirSync(path.dirname(exePath), { recursive: true });
    fs.copyFileSync(base, exePath);
    const child = spawn(exePath, ["-t", "127.0.0.1"], {
      detached: true,
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", error => this.log(`Игра ${exeName}: ${error.message}`, "warn"));
    child.unref();
    this.procs.set(key, { child, dir, exeName, count: 1 });
    this.log(`Запускаю игру: ${path.basename(exeName)}${resolved.game ? ` (${resolved.game})` : ""}`, "info");
  }

  removeDir(dir) {
    try { if (dir && fs.existsSync(dir)) fs.rmSync(dir, { recursive: true, force: true }); } catch { /* locked */ }
  }

  kill(applicationId, name) {
    const key = String(applicationId || name || "game");
    this.pending.delete(key);
    const record = this.procs.get(key);
    if (!record) return;
    record.count -= 1;
    if (record.count > 0) return;
    this.procs.delete(key);
    try { record.child.kill(); } catch { /* already gone */ }
    setTimeout(() => this.removeDir(record.dir), 500);
    this.log(`Останавливаю игру: ${record.exeName}`, "info");
  }

  killAll() {
    this.pending.clear();
    if (this.retryTimer) { clearTimeout(this.retryTimer); this.retryTimer = null; }
    for (const key of [...this.procs.keys()]) {
      const record = this.procs.get(key);
      this.procs.delete(key);
      try { record.child.kill(); } catch { /* already gone */ }
      setTimeout(() => this.removeDir(record.dir), 500);
    }
    setTimeout(() => this.removeDir(SESSION_DIR), 1000);
  }
}

module.exports = { GameProcessManager };
