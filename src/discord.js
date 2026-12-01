const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const net = require("node:net");
const { execFile, spawn } = require("node:child_process");
const { promisify } = require("node:util");
const run = promisify(execFile);

const isWindows = process.platform === "win32";
const isLinux = process.platform === "linux";

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function freePort() {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function targets(port) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535) return null;
  try {
    const response = await fetch(`http://127.0.0.1:${port}/json`, {
      signal: AbortSignal.timeout(2000),
      redirect: "error",
    });
    const entries = await response.json();
    if (!Array.isArray(entries)) return null;
    return (
      entries.find((entry) => {
        try {
          const page = new URL(entry.url);
          const socket = new URL(entry.webSocketDebuggerUrl);
          return (
            entry.type === "page" &&
            page.protocol === "https:" &&
            page.hostname === "discord.com" &&
            /^\/(app|channels)(\/|$)/.test(page.pathname) &&
            socket.protocol === "ws:" &&
            socket.hostname === "127.0.0.1" &&
            Number(socket.port) === port
          );
        } catch {
          return false;
        }
      }) || null
    );
  } catch {
    return null;
  }
}

async function commandExists(cmd) {
  const probe = isWindows ? "where" : "which";
  try {
    await run(probe, [cmd], { timeout: 5000, windowsHide: true });
    return true;
  } catch {
    return false;
  }
}

async function findLinuxExecutable() {
  const envBin = process.env.DISCORD_BIN;
  if (envBin) {
    try {
      await fs.access(envBin, fsSync.constants.X_OK);
      return { path: envBin, name: path.basename(envBin) };
    } catch {
      throw new Error(`DISCORD_BIN задан, но файл не найден или не исполняемый: ${envBin}`);
    }
  }

  try {
    const { stdout } = await run("ps", ["-eo", "args"], { timeout: 5000 });
    for (const line of stdout.split("\n")) {
      const m = line.match(/(^|\s)(\/\S*\/(Discord|DiscordCanary|DiscordPTB))(\s|$)/);
      if (m) {
        const candidate = m[2];
        try {
          await fs.access(candidate, fsSync.constants.X_OK);
          return { path: candidate, name: path.basename(candidate) };
        } catch { /* continue */ }
      }
    }
  } catch { /* ignore */ }

  const candidates = [
    "/usr/share/discord/Discord",
    "/usr/share/discord-canary/DiscordCanary",
    "/usr/share/discord-ptb/DiscordPTB",
    "/opt/discord/Discord",
    "/opt/Discord/Discord",
    "/opt/discord-canary/DiscordCanary",
    "/opt/discord-ptb/DiscordPTB",
    "/snap/discord/current/usr/share/discord/Discord",
    "/snap/discord-canary/current/usr/share/discord-canary/DiscordCanary",
    "/snap/discord-ptb/current/usr/share/discord-ptb/DiscordPTB",
  ];

  for (const name of ["discord", "discord-canary", "discord-ptb", "Discord"]) {
    try {
      const { stdout } = await run("which", [name], { timeout: 5000 });
      const p = stdout.trim().split("\n")[0];
      if (p) candidates.unshift(p);
    } catch { /* not on PATH */ }
  }

  const home = process.env.HOME || "";
  if (home) {
    for (const branch of ["Discord", "DiscordCanary", "DiscordPTB"]) {
      candidates.push(path.join(home, ".local", "share", branch, branch));
    }
  }

  const seen = new Set();
  for (const candidate of candidates) {
    if (!candidate || seen.has(candidate)) continue;
    seen.add(candidate);
    try {
      await fs.access(candidate, fsSync.constants.X_OK);
      return { path: candidate, name: path.basename(candidate) };
    } catch { /* try next */ }
  }

  throw new Error(
    "Discord не найден. Установи Discord на сервер (deb/tar) или задай DISCORD_BIN=/путь/к/Discord."
  );
}

async function findWindowsExecutable() {
  const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
  const powershell = path.join(system, "WindowsPowerShell", "v1.0", "powershell.exe");
  try {
    const result = await run(
      powershell,
      [
        "-NoProfile",
        "-NonInteractive",
        "-Command",
        "Get-Process -Name Discord,DiscordPTB,DiscordCanary -ErrorAction SilentlyContinue | Where-Object { $_.Path } | Select-Object -First 1 -ExpandProperty Path",
      ],
      { windowsHide: true, timeout: 10000 }
    );
    const candidate = result.stdout.trim();
    if (candidate && /^Discord(?:PTB|Canary)?\.exe$/i.test(path.basename(candidate))) {
      await fs.access(candidate);
      return { path: candidate, name: path.basename(candidate) };
    }
  } catch { /* Fall back to installed desktop branches. */ }
  for (const branch of ["Discord", "DiscordPTB", "DiscordCanary"]) {
    const directory = path.join(process.env.LOCALAPPDATA || "", branch);
    try {
      const versions = (await fs.readdir(directory)).filter((name) => /^app-\d+(\.\d+)*$/.test(name));
      versions.sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
      for (const version of versions) {
        const candidate = path.join(directory, version, `${branch}.exe`);
        try {
          await fs.access(candidate);
          return { path: candidate, name: path.basename(candidate) };
        } catch { /* Try the next build. */ }
      }
    } catch { /* Try the next installed branch. */ }
  }
  throw new Error("Настольный Discord не найден.");
}

async function findExecutable() {
  if (isWindows) return findWindowsExecutable();
  return findLinuxExecutable();
}

async function killDiscord(name) {
  if (isWindows) {
    const system = path.join(process.env.SystemRoot || "C:\\Windows", "System32");
    try {
      await run(path.join(system, "taskkill.exe"), ["/F", "/IM", name, "/T"], {
        windowsHide: true,
        timeout: 10000,
      });
    } catch { /* not running */ }
    return;
  }
  const names = new Set([name, "Discord", "DiscordCanary", "DiscordPTB", "discord", "discord-canary", "discord-ptb"]);
  for (const n of names) {
    try { await run("pkill", ["-f", n], { timeout: 5000 }); } catch { /* ignore */ }
  }
  await delay(1500);
  for (const n of names) {
    try { await run("pkill", ["-9", "-f", n], { timeout: 5000 }); } catch { /* ignore */ }
  }
  await delay(500);
}

async function launchDiscord(executable, port, logger) {
  const args = [`--remote-debugging-port=${port}`, "--remote-debugging-address=127.0.0.1"];
  const env = { ...process.env };

  const needsXvfb = isLinux && !process.env.DISPLAY;
  let command = executable.path;
  let commandArgs = args;

  if (needsXvfb) {
    const hasXvfbRun = await commandExists("xvfb-run");
    if (!hasXvfbRun) {
      throw new Error(
        "Headless сервер без DISPLAY. Установи xvfb: sudo apt-get install -y xvfb libgtk-3-0 libnss3 libasound2 libgbm1 libxss1"
      );
    }
    command = "xvfb-run";
    commandArgs = ["-a", "--server-args=-screen 0 1280x720x24 -nolisten tcp", executable.path, ...args];
    logger.info("DISPLAY не найден, запускаю Discord через xvfb-run.");
  }

  logger.info(`Запускаю Discord: ${command} ${commandArgs.join(" ")}`);
  const child = spawn(command, commandArgs, {
    detached: true,
    stdio: "ignore",
    env,
    windowsHide: true,
  });
  child.on("error", (error) => logger.error(`Ошибка запуска Discord: ${error.message}`));
  child.unref();
  return child;
}

async function waitForTarget(port, timeoutMs, cancelled) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (cancelled && cancelled()) return null;
    const target = await targets(port);
    if (target) return target;
    await delay(1500);
  }
  return null;
}

module.exports = {
  delay,
  freePort,
  targets,
  findExecutable,
  killDiscord,
  launchDiscord,
  waitForTarget,
};
