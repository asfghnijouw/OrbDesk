const assert = require("node:assert/strict");
const { test, before, after } = require("node:test");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GameProcessManager } = require(path.join(__dirname, "..", "src", "games.cjs"));

const CACHE = path.join(os.tmpdir(), `orbdesk-test-catalogue-${process.pid}.json`);
const realFetch = global.fetch;
const make = (log = () => {}) => new GameProcessManager({ log, cacheFile: CACHE });
const respond = list => ({ ok: true, text: async () => JSON.stringify(list) });

const CATALOG = [
  { id: "1461154307171811401", name: "ARKNIGHTS: ENDFIELD", aliases: [], executables: [{ os: "win32", name: "endfield.exe" }] },
  { id: "363445589247131668", name: "ROBLOX", aliases: [], executables: [{ os: "win32", name: "robloxplayerbeta.exe" }] },
  { id: "1402418337052622949", name: "Subnautica", aliases: [], executables: [{ os: "win32", name: "Subnautica.exe" }] },
  { id: "1505320535268261888", name: "Subnautica 2", aliases: [], executables: [], hook: true },
  { id: "1000000000000000001", name: "s&box", aliases: [], executables: [{ os: "win32", name: "sbox/sbox.exe" }] },
];

before(() => {
  try { fs.rmSync(CACHE, { force: true }); } catch { /* no cache */ }
});

after(() => {
  global.fetch = realFetch;
  try { fs.rmSync(CACHE, { force: true }); } catch { /* no cache */ }
});

test("resolves the real game behind a campaign title", async () => {
  global.fetch = async () => respond(CATALOG);
  const manager = make();
  // "RE-FACTOR: GILBERTA" is the campaign; Arknights: Endfield is the game.
  const resolved = await manager.resolve("999", ["RE-FACTOR: GILBERTA", "Arknights: Endfield"]);
  assert.equal(resolved.real, true);
  assert.equal(resolved.exe, "endfield.exe");
});

test("picks the longest catalogue name from the quest copy", async () => {
  global.fetch = async () => respond(CATALOG);
  const manager = make();
  // "unbetiteltes Boxspiel on Roblox" must map to ROBLOX, not s&box (sbox inside "boxspiel").
  const resolved = await manager.resolve("999", ["UNBETITELTES BOXSPIEL", "Играйте в unbetiteltes Boxspiel on Roblox 15 минут"]);
  assert.equal(resolved.real, true);
  assert.equal(resolved.exe, "robloxplayerbeta.exe");
});

test("application id wins when it points at a real game", async () => {
  global.fetch = async () => respond(CATALOG);
  const manager = make();
  const resolved = await manager.resolve("1402418337052622949", ["Some Campaign"]);
  assert.equal(resolved.real, true);
  assert.equal(resolved.exe, "Subnautica.exe");
});

test("does not launch a shorter game when the real one has no exe", async () => {
  global.fetch = async () => respond(CATALOG);
  const manager = make();
  const resolved = await manager.resolve("999", ["Обновление 2.0 РД Subnautica 2: Tартрех"]);
  assert.equal(resolved.real, false);
  assert.equal(resolved.reason, "noexe");
  assert.equal(resolved.game, "Subnautica 2");
  assert.equal(resolved.hook, true);
});

test("reports the reason each download path failed", async () => {
  const logs = [];
  const manager = new GameProcessManager({ log: (message, level) => logs.push(`${level}: ${message}`), cacheFile: CACHE });
  manager.downloaders = [
    ["net.fetch", async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }); }],
    ["fetch", async () => { throw Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }); }],
    ["https", async () => { throw new Error("timeout"); }],
  ];
  const resolved = await manager.resolve("999", ["ROBLOX"]);
  assert.equal(resolved.reason, "catalog");
  const line = logs.find(text => text.includes("Не удалось загрузить каталог игр Discord"));
  assert.ok(line, "catalogue failure must be logged");
  assert.ok(line.includes("net.fetch: ENOTFOUND"), "net.fetch reason must be reported");
  assert.ok(line.includes("fetch: ECONNRESET"), "undici reason must be reported");
  assert.ok(line.includes("https: timeout"), "https reason must be reported");
});

test("reports an unavailable catalogue instead of blaming the game", async () => {
  const logs = [];
  const manager = make((message, level) => logs.push(`${level}: ${message}`));
  // Every download path is offline; the real machine may still reach Discord.
  manager.download = async () => { throw new Error("fetch: ENOTFOUND, https: ENOTFOUND"); };
  const resolved = await manager.resolve("999", ["ROBLOX"]);
  assert.equal(resolved.real, false);
  assert.equal(resolved.reason, "catalog");
  assert.ok(!logs.some(line => line.includes("нет в каталоге игр")), "must not blame the catalogue contents");
});

test("replays queued spawns once the catalogue recovers", async () => {
  const manager = make();
  manager.download = async () => { throw new Error("fetch: ENOTFOUND, https: ENOTFOUND"); };
  await manager.spawn("999", "ROBLOX", ["ROBLOX"]);
  assert.equal(manager.pending.size, 1);
  assert.equal(manager.procs.size, 0, "nothing must be launched while the catalogue is missing");

  manager.download = async () => CATALOG;
  const spawned = [];
  manager.spawn = async (id, name) => { spawned.push(name); };
  manager.retryAt = 0;
  await manager.loadDetectable();
  await new Promise(resolve => setTimeout(resolve, 20));
  assert.deepEqual(spawned, ["ROBLOX"]);
  assert.equal(manager.pending.size, 0);
});
