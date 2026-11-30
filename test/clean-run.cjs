const assert = require("node:assert/strict");
const { test } = require("node:test");
const fs = require("node:fs");
const path = require("node:path");
const vm = require("node:vm");
const { execFileSync } = require("node:child_process");
const root = path.join(__dirname, "..");
const engine = fs.readFileSync(path.join(root, "src", "engine.js"), "utf8");

test("application scripts parse", () => {
  for (const file of ["src/main.cjs", "src/preload.cjs", "src/engine.js", "src/ui/app.js", "src/ui/i18n.js", "scripts/build.js"]) {
    execFileSync(process.execPath, ["--check", path.join(root, file)]);
  }
});

test("renderer element references match the independent HTML", () => {
  const html = fs.readFileSync(path.join(root, "src/ui/index.html"), "utf8");
  const script = fs.readFileSync(path.join(root, "src/ui/app.js"), "utf8");
  const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
  for (const match of script.matchAll(/element\("([^"]+)"\)/g)) assert(ids.has(match[1]), match[1]);
});

test("missing Discord modules are reported without an unhandled error", async () => {
  const events = [];
  let clock = 0;
  const sandbox = {
    window: {},
    Date: { now: () => clock },
    console: { log: value => events.push(JSON.parse(value.slice(14))) },
    setTimeout(callback, milliseconds) { return setTimeout(() => { clock += milliseconds; callback(); }, 0); }
  };
  await vm.runInNewContext(engine, sandbox);
  assert(events.some(event => event.view?.phase === "error"));
  assert(events.some(event => event.level === "error"));
});

test("empty quest list can start and stop without making account requests", async () => {
  const events = [];
  const sandbox = {
    window: { Vencord: { Webpack: { Common: {
      RestAPI: { post: () => { throw new Error("Unexpected account request"); } },
      QuestsStore: { quests: new Map(), getQuest() {} },
      FluxDispatcher: { dispatch() {}, subscribe() {}, unsubscribe() {} }
    } } } },
    setTimeout,
    console: { log(value) {
      const event = JSON.parse(value.slice(14));
      events.push(event);
      if (event.view?.quests) sandbox.window.__orbDeskEngine.stop();
    } }
  };
  await vm.runInNewContext(engine, sandbox);
  assert(events.some(event => event.view?.phase === "running"));
  assert.equal(events.at(-1).view?.phase, "idle");
});

for (const credited of [true, false]) {
  test(credited ? "server-confirmed video reward is counted" : "rejected reward is never counted as received", async () => {
    let clock = 100000;
    class Clock extends Date {
      constructor(...arguments_) { super(...(arguments_.length ? arguments_ : [clock])); }
      static now() { return clock; }
    }
    const quest = {
      id: "12345",
      config: { expiresAt: "2999-01-01", messages: { questName: "Fixture quest" }, taskConfig: { tasks: { WATCH_VIDEO: { target: 1 } } } },
      userStatus: {}
    };
    const calls = [];
    const events = [];
    const sandbox = {
      Date: Clock,
      setTimeout(callback, milliseconds) { return setTimeout(() => { clock += milliseconds; callback(); }, 1); },
      window: { Vencord: { Webpack: { Common: {
        QuestsStore: { quests: new Map([[quest.id, quest]]), getQuest: () => quest },
        FluxDispatcher: { dispatch() {}, subscribe() {}, unsubscribe() {} },
        RestAPI: { async post({ url }) {
          calls.push(url);
          if (url.endsWith("/enroll")) { quest.userStatus.enrolledAt = "now"; return { status: 200, body: {} }; }
          if (url.endsWith("/video-progress")) return { status: 200, body: credited ? { completed_at: "now" } : {} };
          if (url.endsWith("/claim-reward")) return { status: credited ? 200 : 400, body: {} };
          throw new Error("Unexpected endpoint " + url);
        } }
      } } } },
      console: { log(value) {
        const event = JSON.parse(value.slice(14));
        events.push(event);
        if (event.view?.done === 1 || event.level === "warn") sandbox.window.__orbDeskEngine.stop();
      } }
    };
    await vm.runInNewContext(engine, sandbox);
    assert(calls.some(url => url.endsWith("/claim-reward")));
    assert.equal(events.some(event => event.view?.done === 1), credited);
  });
}

test("stale quests are skipped when Discord has no quest to deliver", async () => {
  const events = [];
  const calls = [];
  const quest = {
    id: "12345",
    config: { expiresAt: "2999-01-01", messages: { questName: "Fixture quest" }, taskConfig: { tasks: { WATCH_VIDEO: { target: 1 } } } },
    userStatus: {}
  };
  const sandbox = {
    Date,
    setTimeout,
    window: { Vencord: { Webpack: { Common: {
      QuestsStore: { quests: new Map([[quest.id, quest]]), getQuest: () => quest },
      FluxDispatcher: { dispatch() {}, subscribe() {}, unsubscribe() {} },
      RestAPI: {
        get({ url }) { calls.push(url); return { status: 200, body: { creative: { creative_type: 4 } } }; },
        async post({ url }) { calls.push(url); return { status: 200, body: {} }; }
      }
    } } } },
    console: { log(value) {
      const event = JSON.parse(value.slice(14));
      events.push(event);
      if (event.view?.quests) sandbox.window.__orbDeskEngine.stop();
    } }
  };
  await vm.runInNewContext(engine, sandbox);
  assert(calls.includes("/quests/decision?placement=1"));
  assert(!calls.some(url => String(url).includes("/enroll")));
  assert(events.some(event => event.view?.phase === "running"));
});

test("REST rejection is reported as a readable Discord error", async () => {
  const events = [];
  const quest = {
    id: "12345",
    config: { expiresAt: "2999-01-01", messages: { questName: "Fixture quest" }, taskConfig: { tasks: { WATCH_VIDEO: { target: 1 } } } },
    userStatus: {}
  };
  const sandbox = {
    Date,
    setTimeout,
    window: { Vencord: { Webpack: { Common: {
      QuestsStore: { quests: new Map([[quest.id, quest]]), getQuest: () => quest },
      FluxDispatcher: { dispatch() {}, subscribe() {}, unsubscribe() {} },
      RestAPI: { async post() {
        throw { status: 404, body: { message: "Unknown quest", code: 260008 } };
      } }
    } } } },
    console: { log(value) {
      const event = JSON.parse(value.slice(14));
      events.push(event);
      if (event.level === "warn") sandbox.window.__orbDeskEngine.stop();
    } }
  };
  await vm.runInNewContext(engine, sandbox);
  const warnings = events.filter(event => event.level === "warn").map(event => event.message);
  assert(warnings.some(message => message.includes("Unknown quest")));
  assert(!warnings.some(message => message.includes("[object Object]")));
});

for (const loginDelay of [0, 5000]) {
  test(`startup waits for delayed modules and login (${loginDelay}ms)`, async () => {
    let clock = 0;
    const events = [];
    const questStore = { quests: new Map(), getQuest() {} };
    const common = {
      RestAPI: { post() {} },
      UserStore: { getCurrentUser: () => clock >= loginDelay ? {} : null },
      get QuestsStore() { return clock >= 3000 ? questStore : null; },
      get FluxDispatcher() { return clock >= 3000 ? { dispatch() {}, subscribe() {}, unsubscribe() {} } : null; }
    };
    const sandbox = {
      window: { Vencord: { Webpack: { Common: common } } },
      Date: { now: () => clock },
      setTimeout(callback, milliseconds) { return setTimeout(() => { clock += milliseconds; callback(); }, 0); },
      console: { log(value) {
        const event = JSON.parse(value.slice(14));
        events.push(event);
        if (event.view?.quests) sandbox.window.__orbDeskEngine.stop();
      } }
    };
    await vm.runInNewContext(engine, sandbox);
    assert(clock >= Math.max(3000, loginDelay));
    assert(events.some(event => event.view?.phase === "connecting"));
    assert(events.some(event => event.view?.phase === "running"));
    assert(!events.some(event => event.view?.phase === "error"));
  });
}

for (const reload of [false, true]) {
  test(`desktop startup retries until engine is ready (reload=${reload})`, async () => {
    const main = fs.readFileSync(path.join(root, "src/main.cjs"), "utf8");
    const start = main.indexOf("async function initializeEngine(");
    const end = main.indexOf("\n}\n", start) + 2;
    assert(start >= 0 && end > start);
    let clock = 0;
    let connections = 0;
    let injections = 0;
    const updates = [];
    class Connection {
      constructor() { this.socket = { readyState: 1 }; this.initializing = true; this.number = ++connections; }
      async ready() {}
      async call() {}
      close() { this.socket.readyState = 3; }
      async evaluate(expression) {
        if (reload && this.number === 1) throw new Error("Execution context destroyed");
        if (expression.startsWith("typeof webpack")) return clock >= 2000;
        if (expression === "ENGINE_FIXTURE") { injections++; return; }
        return { phase: clock >= 5000 ? "running" : "initializing", detail: "Загрузка Discord" };
      }
    }
    const sandbox = {
      fs: { readFile: async () => "ENGINE_FIXTURE" }, path, __dirname: path.join(root, "src"),
      Date: { now: () => clock }, WebSocket: { OPEN: 1 }, DesktopConnection: Connection,
      targets: async () => ({}), update: value => updates.push(value),
      delay: async milliseconds => { clock += milliseconds; }
    };
    vm.runInNewContext("let connection = null;\n" + main.slice(start, end) + "\nglobalThis.boot = initializeEngine;", sandbox);
    await sandbox.boot(12345, () => false);
    assert(clock >= 5000);
    assert.equal(injections, 1);
    assert.equal(connections, reload ? 2 : 1);
    assert(updates.some(value => value.phase === "connecting"));
  });
}

for (const lookup of ["shape", "cache"]) {
  test(`singular QuestStore is found through ${lookup}`, async () => {
    const events = [];
    const questStore = { quests: new Map(), getQuest() {} };
    const webpack = {
      Common: {
        RestAPI: { post() {} },
        FluxDispatcher: { dispatch() {}, subscribe() {}, unsubscribe() {} }
      },
      cache: lookup === "cache" ? { loaded: { exports: { A: questStore } } } : {},
      findByProps: lookup === "shape" ? (...methods) => methods.includes("getQuest") ? questStore : null : undefined
    };
    const sandbox = {
      window: { Vencord: { Webpack: webpack } },
      setTimeout,
      console: { log(value) {
        const event = JSON.parse(value.slice(14));
        events.push(event);
        if (event.view?.quests) sandbox.window.__orbDeskEngine.stop();
      } }
    };
    await vm.runInNewContext(engine, sandbox);
    assert(events.some(event => event.view?.phase === "running"));
    assert(!events.some(event => event.view?.phase === "error"));
  });
}

test("quest modules are found across multiple webpack runtimes", async () => {
  const events = [];
  const dispatcher = { dispatch() {}, subscribe() {}, unsubscribe() {} };
  const questStore = { quests: new Map(), getQuest() {}, _dispatcher: dispatcher };
  const api = {
    get({ url }) {
      assert.equal(url, "/users/@me");
      return { status: 200, body: { id: "123" } };
    },
    post() {}, put() {}, patch() {}, del() {}
  };
  const runtimes = [
    { m: {}, c: { 1: { exports: { A: questStore } }, 2: { exports: { h: dispatcher, Bo: api } } } },
    { m: {}, c: { 3: { exports: { default: { getQuest() {}, quests() {}, dispatch() {}, subscribe() {}, unsubscribe() {}, get() {}, post() {} } } } } }
  ];
  const chunk = [];
  chunk.push = entry => { entry[2](runtimes[0]); entry[2](runtimes[1]); };
  chunk.pop = () => {};
  const sandbox = {
    window: {},
    webpackChunkdiscord_app: chunk,
    setTimeout,
    console: { log(value) {
      const event = JSON.parse(value.slice(14));
      events.push(event);
      if (event.view?.quests) sandbox.window.__orbDeskEngine.stop();
    } }
  };
  await vm.runInNewContext(engine, sandbox);
  assert(events.some(event => event.view?.phase === "running"));
  assert(!events.some(event => event.view?.phase === "error"));
  assert(!events.some(event => event.level === "warn"));
});
