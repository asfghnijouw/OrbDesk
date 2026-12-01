(async () => {
  window.__orbDeskEngine?.stop();
  let active = true;
  let skipAllRequested = false;
  const skipIds = new Set();
  let releaseCurrent = () => {}; // compat
  let onStopCleanup = () => {};
  let claimed = 0;
  const status = { phase: "initializing", error: null };
  const emit = event => console.log("ORBDESK_EVENT " + JSON.stringify(event));
  const log = (message, level = "info") => emit({ message, level });
  const sleep = async milliseconds => {
    const end = Date.now() + milliseconds;
    while (active && Date.now() < end) await new Promise(resolve => setTimeout(resolve, Math.min(500, end - Date.now())));
  };

  // Concurrent task tracking
  const activeTasks = new Map(); // questId -> { id, name, type, progress, seconds, target }
  const taskAbort = new Map();   // questId -> { skip: boolean }

  function emitActiveView(extra = {}) {
    const tasks = [...activeTasks.values()].map(t => ({ ...t }));
    const first = tasks[0] || null;
    emit({
      view: {
        activeTasks: tasks,
        current: first ? first.name : null,
        type: first ? first.type : null,
        progress: first ? first.progress : 0,
        seconds: first ? first.seconds : 0,
        target: first ? first.target : 0,
        ...extra,
      }
    });
  }

  function isTaskSkipped(questId) {
    return !active || skipAllRequested || (taskAbort.get(questId)?.skip === true);
  }

  window.__orbDeskEngine = {
    status() { return { ...status, activeCount: activeTasks.size }; },
    stop() {
      active = false;
      status.phase = "idle";
      for (const c of taskAbort.values()) c.skip = true;
      releaseCurrent();
      try { onStopCleanup(); } catch { /* ignore */ }
      emit({ view: { phase: "idle", current: null, activeTasks: [] } });
    },
    skip(questId) {
      if (questId && taskAbort.has(questId)) {
        taskAbort.get(questId).skip = true;
        return;
      }
      if (activeTasks.size <= 1) {
        skipAllRequested = true;
        for (const c of taskAbort.values()) c.skip = true;
      } else {
        const first = activeTasks.keys().next().value;
        if (first && taskAbort.has(first)) taskAbort.get(first).skip = true;
      }
    },
    // Expose concurrency config for runtime tuning
    setConcurrency(n) {
      const v = Math.max(1, Math.min(10, Number(n) || 1));
      window.__orbDeskConcurrency = v;
    }
  };

  try {
    let identifiedApi;
    let forcedLoad = false;
    async function locateModules() {
      const webpack = window.Vencord?.Webpack;
      const common = webpack?.Common || {};
      // Discord runs several webpack runtimes on one page. The chunk push callback
      // fires once per runtime, so keeping only the last require misses modules
      // that live in another runtime (notably the quest store).
      const runtimes = [];
      if (typeof webpackChunkdiscord_app !== "undefined") {
        webpackChunkdiscord_app.push([[Symbol()], {}, require => { runtimes.push(require); }]);
        webpackChunkdiscord_app.pop();
      }
      const collect = () => {
        const values = [];
        const addCache = cache => {
          if (!cache) return;
          const modules = cache instanceof Map ? cache.values() : Object.values(cache);
          for (const module of modules) {
            try {
              const value = module?.exports;
              values.push(value);
              for (const key of Object.keys(value || {})) {
                try { values.push(value[key]); } catch { /* Skip unavailable lazy exports. */ }
              }
            } catch { /* Skip unavailable modules. */ }
          }
        };
        addCache(webpack?.cache);
        for (const runtime of runtimes) addCache(runtime?.c);
        return values;
      };
      let exports = collect();
      const isDispatcher = value => {
        try {
          return value && typeof value.dispatch === "function" &&
            typeof value.subscribe === "function" && typeof value.unsubscribe === "function";
        } catch { return false; }
      };
      const isApi = value => {
        try {
          return value && typeof value.get === "function" && typeof value.post === "function" &&
            typeof (value.put || value.patch) === "function" &&
            typeof (value.del || value.delete) === "function";
        } catch { return false; }
      };
      function find(name, methods) {
        const matches = value => {
          try {
            return value && methods.every(method => typeof value[method] === "function") &&
              (name !== "QuestsStore" || typeof value.quests?.values === "function");
          }
          catch { return false; }
        };
        try { if (matches(common[name])) return common[name]; } catch {}
        try {
          const candidate = webpack?.findByProps?.(...methods);
          if (matches(candidate)) return candidate;
        } catch {}
        return exports.find(matches);
      }
      let quests = find("QuestsStore", ["getQuest"]);
      let dispatcher = find("FluxDispatcher", ["dispatch", "subscribe", "unsubscribe"]);
      // The quest store's own dispatcher is the real Flux instance; method-name
      // searches can also hit localization proxies that expose the same names.
      if (quests && isDispatcher(quests._dispatcher)) dispatcher = quests._dispatcher;
      const hasApiCandidate = exports.some(isApi);
      if (!quests || !dispatcher || (!identifiedApi && !hasApiCandidate)) {
        // Some builds keep part of the app in unloaded lazy modules.
        if (!forcedLoad) {
          forcedLoad = true;
          for (const runtime of runtimes) {
            try {
              for (const key of Object.keys(runtime?.m || {})) {
                if (runtime.c?.[key]) continue;
                try { runtime(key); } catch { /* Chunk is not available yet. */ }
              }
            } catch { /* Ignore runtimes without a module map. */ }
          }
          exports = collect();
          const loadedQuests = find("QuestsStore", ["getQuest"]);
          if (loadedQuests) quests = loadedQuests;
          if (quests && isDispatcher(quests._dispatcher)) dispatcher = quests._dispatcher;
          else if (!dispatcher) dispatcher = find("FluxDispatcher", ["dispatch", "subscribe", "unsubscribe"]);
        }
      }
      const games = find("RunningGameStore", ["getRunningGames", "getGameForPID"]);
      const streaming = find("ApplicationStreamingStore", ["getStreamerActiveStreamMetadata"]);
      const channels = find("ChannelStore", ["getSortedPrivateChannels"]);
      const guildChannels = find("GuildChannelStore", ["getAllGuilds"]);
      let api = common.RestAPI || identifiedApi;
      if (!api) {
        const candidates = [];
        const seen = new Set();
        for (const candidate of exports) {
          try {
            if (!isApi(candidate) || seen.has(candidate)) continue;
            seen.add(candidate);
            candidates.push(candidate);
          } catch { /* Ignore unusable candidates. */ }
        }
        for (const candidate of candidates) {
          try {
            const response = await Promise.race([
              candidate.get({ url: "/users/@me" }),
              new Promise((resolve, reject) => setTimeout(() => reject(new Error("API timeout")), 5000))
            ]);
            if (response?.status === 200 && typeof response.body?.id === "string") { api = candidate; break; }
          } catch { /* Try the next HTTP client. */ }
        }
      }
      const missing = [];
      if (!api) missing.push("HTTP API");
      if (!quests?.quests?.values) missing.push("хранилище квестов (getQuest)");
      if (!dispatcher) missing.push("диспетчер событий");
      identifiedApi = api;
      let loggedIn = true;
      try {
        if (typeof common.UserStore?.getCurrentUser === "function") loggedIn = Boolean(common.UserStore.getCurrentUser());
      } catch { loggedIn = false; }
      return { api, quests, dispatcher, games, streaming, channels, guildChannels, missing, loggedIn };
    }
    const initializationDeadline = Date.now() + 120000;
    let modules;
    let lastDetail = "";
    while (active) {
      modules = await locateModules();
      if (!modules.missing.length && modules.loggedIn) break;
      const detail = modules.loggedIn
        ? `Discord загружается. Ожидаю модули: ${modules.missing.join(", ")}.`
        : "Ожидаю входа в аккаунт Discord.";
      status.detail = detail;
      if (Date.now() >= initializationDeadline) throw new Error(detail + " Время ожидания истекло.");
      if (detail !== lastDetail) {
        lastDetail = detail;
        emit({ view: { phase: "connecting", detail, error: null } });
      }
      await sleep(1000);
    }
    if (!active) return;
    const { api, quests, dispatcher, games, streaming, channels, guildChannels } = modules;

    async function request(method, url, body) {
      if (!active) throw new Error("Остановлено");
      if (!/^\/quests\/\d+\/(enroll|heartbeat|video-progress|claim-reward)$/.test(url)) throw new Error("Недопустимый путь запроса.");
      let response;
      try {
        response = await api[method]({ url, body });
      } catch (error) {
        // Current Discord REST client rejects non-2xx responses with the same
        // {status, body} shape that successful calls resolve to.
        if (!error || typeof error !== "object" || typeof error.status !== "number" || !error.body) throw error;
        response = error;
      }
      if (!response || response.status < 200 || response.status >= 300 || typeof response.body !== "object") {
        const detail = response?.body?.message || response?.body?.code;
        throw new Error(`Discord ответил HTTP ${response?.status || "?"}${detail ? `: ${detail}` : ""}`);
      }
      return response.body;
    }
    const types = ["WATCH_VIDEO", "WATCH_VIDEO_ON_MOBILE", "PLAY_ON_DESKTOP", "PLAY_ON_DESKTOP_V2", "STREAM_ON_DESKTOP", "PLAY_ACTIVITY"];
    const taskOf = quest => {
      const config = quest.config.taskConfig ?? quest.config.taskConfigV2;
      const type = types.find(type => config?.tasks?.[type]);
      return type ? { type, target: config.tasks[type].target } : null;
    };
    const nameOf = quest => quest.config.messages?.questName || quest.config.application?.name || "Квест";

    // Resource slots to prevent conflicts between quests that need the same Discord resource.
    // stream: only one stream spoof at a time
    // desktop: multiple fake games can run in parallel (tracked in fakeDesktopGames registry)
    const slots = { stream: Promise.resolve() };

    async function withSlot(name, fn) {
      const prev = slots[name] || Promise.resolve();
      let release;
      slots[name] = new Promise(r => { release = r; });
      await prev.catch(() => {});
      try { return await fn(); }
      finally { release(); }
    }

    // Multi-game desktop support: maintain a registry of fake running games so multiple
    // PLAY_ON_DESKTOP quests can progress simultaneously (like orbshacker multi-game mode).
    const fakeDesktopGames = [];
    let desktopPatched = false;
    let realGetRunningGames = null;
    let realGetGameForPID = null;

    function patchDesktopStore() {
      if (desktopPatched || !games) return;
      if (typeof games.getRunningGames === "function") {
        realGetRunningGames = games.getRunningGames;
        games.getRunningGames = () => {
          const real = safeCall(realGetRunningGames, games, []) || [];
          // Merge, preferring our fake entries by pid to avoid duplicates
          const fakePids = new Set(fakeDesktopGames.map(g => g.pid));
          return [...real.filter(g => !fakePids.has(g?.pid)), ...fakeDesktopGames];
        };
      }
      if (typeof games.getGameForPID === "function") {
        realGetGameForPID = games.getGameForPID;
        games.getGameForPID = (pid) => fakeDesktopGames.find(g => g.pid === pid) || safeCall(realGetGameForPID, games, null, pid);
      }
      desktopPatched = true;
    }

    function unpatchDesktopStore() {
      if (!desktopPatched || !games) return;
      if (fakeDesktopGames.length > 0) return; // still active
      if (realGetRunningGames) games.getRunningGames = realGetRunningGames;
      if (realGetGameForPID) games.getGameForPID = realGetGameForPID;
      realGetRunningGames = null;
      realGetGameForPID = null;
      desktopPatched = false;
    }

    function safeCall(fn, ctx, fallback, ...args) {
      try { return fn.apply(ctx, args); } catch { return fallback; }
    }

    onStopCleanup = () => {
      if (dispatcher && fakeDesktopGames.length > 0) {
        try {
          dispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [...fakeDesktopGames], added: [], games: safeCall(realGetRunningGames, games, []) || [] });
        } catch { /* ignore */ }
      }
      fakeDesktopGames.length = 0;
      unpatchDesktopStore();
    };

    async function work(quest, task) {
      const { type, target } = task;
      const questId = quest.id;
      if (!Number.isFinite(target) || target <= 0) throw new Error("У квеста отсутствует цель.");
      const applicationId = quest.config.application?.id;
      const name = nameOf(quest);
      let progress = quest.userStatus?.progress?.[type]?.value || 0;
      let lastChange = Date.now();
      const deadline = Date.now() + Math.max(600000, (target - progress + 300) * 1000);
      const cleanups = [];
      let cleaned = false;
      const release = () => {
        if (cleaned) return;
        cleaned = true;
        for (const cleanup of cleanups.reverse()) {
          try { cleanup(); } catch (error) { log(String(error.message || error), "warn"); }
        }
      };
      taskAbort.set(questId, { skip: false });

      function report(value) {
        if (!active) return;
        if (Number.isFinite(value) && value > progress) {
          progress = Math.min(value, target);
          lastChange = Date.now();
        }
        const percent = Math.min(progress / target, 1);
        const detail = progress >= target ? "Завершаю задание..." : percent >= 0.9 ? "Почти готово" : percent >= 0.5 ? "Задание выполняется" : percent >= 0.15 ? "Прогресс зафиксирован" : "Discord регистрирует задание";
        activeTasks.set(questId, { id: questId, name, type, progress: Math.round(percent * 100), seconds: Math.max(0, Math.round(target - progress)), target, detail });
        emitActiveView();
      }

      activeTasks.set(questId, { id: questId, name, type, progress: Math.round(Math.min(progress / target, 1) * 100), seconds: Math.max(0, Math.round(target - progress)), target, detail: "Запуск..." });
      emitActiveView();
      log(`Начинаю: ${name} (${type})`);

      const isDesktop = /^PLAY_ON_DESKTOP/.test(type);
      const isStream = type === "STREAM_ON_DESKTOP";
      const slotName = isStream ? "stream" : null;

      const runTask = async () => {
        try {
          let streamKey;
          if (isDesktop) {
            if (!games) throw new Error("Обработчик игры недоступен в этой версии клиента.");
            patchDesktopStore();
            const exe = (quest.config.application?.name || "game").replace(/[^A-Za-z0-9]/g, "") || "game";
            const pid = Math.floor(Math.random() * 30000 + 1000);
            const debug = {
              cmdLine: `C:\\Program Files\\${exe}\\${exe}.exe`,
              exeName: `${exe}.exe`,
              exePath: `c:/program files/${exe.toLowerCase()}/${exe.toLowerCase()}.exe`,
              hidden: false,
              isLauncher: false,
              id: applicationId,
              name: quest.config.application?.name || exe,
              pid,
              pidPath: [pid],
              processName: quest.config.application?.name || exe,
              start: Date.now() - 60000,
            };
            // Add to shared registry and dispatch full list so multiple desktop quests can run at once.
            fakeDesktopGames.push(debug);
            const allGames = (realGetRunningGames ? safeCall(realGetRunningGames, games, []) : games.getRunningGames?.() || []) || [];
            const fakePids = new Set(fakeDesktopGames.map(g => g.pid));
            const merged = [...allGames.filter(g => !fakePids.has(g?.pid)), ...fakeDesktopGames];
            dispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [], added: [debug], games: merged });
            cleanups.push(() => {
              const idx = fakeDesktopGames.findIndex(g => g.pid === debug.pid);
              if (idx !== -1) fakeDesktopGames.splice(idx, 1);
              try {
                const realNow = (realGetRunningGames ? safeCall(realGetRunningGames, games, []) : games.getRunningGames?.() || []) || [];
                const pidsNow = new Set(fakeDesktopGames.map(g => g.pid));
                const mergedNow = [...realNow.filter(g => !pidsNow.has(g?.pid)), ...fakeDesktopGames];
                dispatcher.dispatch({ type: "RUNNING_GAMES_CHANGE", removed: [debug], added: [], games: mergedNow });
              } catch { /* ignore */ }
              unpatchDesktopStore();
            });
          } else if (isStream) {
            if (!streaming || typeof streaming.getStreamerActiveStreamMetadata !== "function") throw new Error("Обработчик трансляции недоступен в этой версии клиента.");
            const previous = streaming.getStreamerActiveStreamMetadata?.();
            const user = identifiedApi.getCurrentUser?.() || { id: "0" };
            const voice = channels?.getSortedPrivateChannels?.()?.find(channel => channel?.type === 1) || guildChannels?.getPrivateChannelIds?.().map(id => channels?.getChannel?.(id)).find(channel => channel?.type === 1) || { id: "0", guild_id: null };
            streamKey = `call:${voice.id}:${user.id}`;
            const stream = { id: streamKey, pid: Math.floor(Math.random() * 9000 + 1000), sourceName: name, streamType: "guild", guildId: voice.guild_id, channelId: voice.id, ownerId: user.id };
            cleanups.push(() => {
              try { streaming.getStreamerActiveStreamMetadata = () => previous; } catch { /* ignore */ }
            });
            streaming.getStreamerActiveStreamMetadata = () => stream;
          } else if (type === "PLAY_ACTIVITY") {
            const channel = channels?.getSortedPrivateChannels?.()?.[0]?.id;
            if (!channel) throw new Error("Не удалось определить канал для активности.");
            streamKey = `call:${channel}:1`;
          }

          report(progress);

          while (active && !isTaskSkipped(questId) && progress < target) {
            if (Date.now() >= deadline || Date.now() - lastChange > 300000) throw new Error("Прогресс не обновляется. Discord не принимает выполнение.");
            if (type.startsWith("WATCH_VIDEO")) {
              const next = Math.min(target, progress + 7);
              const response = await request("post", `/quests/${questId}/video-progress`, { timestamp: next });
              if (response.completed_at) report(target);
              else report(next);
            } else if (isStream) {
              await sleep(2000);
            } else {
              await sleep(20000);
              if (!active || isTaskSkipped(questId)) break;
              const body = streamKey ? { stream_key: streamKey, terminal: false } : { application_id: applicationId, terminal: false };
              const response = await request("post", `/quests/${questId}/heartbeat`, body);
              report(response.progress?.[type]?.value);
              if (response.completed_at) report(target);
            }
          }
          if (!active || isTaskSkipped(questId)) return false;
          if (streamKey) await request("post", `/quests/${questId}/heartbeat`, { stream_key: streamKey, terminal: true });
          return progress >= target;
        } finally {
          release();
        }
      };

      try {
        if (slotName) return await withSlot(slotName, runTask);
        return await runTask();
      } finally {
        activeTasks.delete(questId);
        taskAbort.delete(questId);
        emitActiveView();
      }
    }
    const completed = new Set();
    const retry = new Map();
    const unavailable = window.__orbDeskUnavailable || (window.__orbDeskUnavailable = new Set());
    let noNewQuests = false;
    async function checkNewQuests() {
      if (typeof api.get !== "function") return;
      try {
        const response = await api.get({ url: "/quests/decision?placement=1" });
        if (response?.status !== 200 || !response.body) return;
        const body = response.body;
        const creative = body.creative;
        noNewQuests = !body.quest?.id && !(creative?.creative_type === 1 && creative.creative_content?.id);
      } catch { /* Keep the previous assumption if the decision service is unavailable. */ }
    }
    const errorText = error => {
      const message = error?.message;
      if (typeof message === "string") return message;
      if (message && typeof message === "object") return String(message.message || message.code || JSON.stringify(message));
      return String(error);
    };
    status.phase = "running";
    emit({ view: { phase: "running", done: 0, error: null, detail: null } });
    log("Подключено. Ищу доступные квесты.", "success");
    let noQuestsLogged = false;

    // Concurrency: how many quests to run in parallel.
    // Desktop quests can now run concurrently (multiple fake games in the shared registry).
    // Stream quests are serialized on a resource slot; videos/activities are fully parallel.
    const maxConcurrent = () => Math.max(1, Math.min(10, Number(window.__orbDeskConcurrency) || 3));
    const running = new Set(); // questIds currently being processed

    async function processQuest(quest) {
      const questId = quest.id;
      if (running.has(questId)) return;
      running.add(questId);
      try {
        // Refresh quest data
        let q = quests.getQuest(questId) || quest;
        if (q.userStatus?.claimedAt || completed.has(questId)) return;
        if (!q.userStatus?.enrolledAt && noNewQuests) return;

        if (!q.userStatus?.enrolledAt) {
          log(`Принимаю ${nameOf(q)}`);
          await request("post", `/quests/${questId}/enroll`, { location: 11 });
          await sleep(1500);
          if (!active) return;
          q = quests.getQuest(questId) || q;
        }

        let ready = Boolean(q.userStatus?.completedAt);
        if (!ready) {
          const task = taskOf(q);
          if (!task) return;
          ready = await work(q, task);
        }
        if (!active) return;
        if (!ready) { retry.set(questId, Date.now() + 300000); return; }

        const response = await request("post", `/quests/${questId}/claim-reward`, { location: 11, platform: 4 });
        if (!active) return;
        if (response.errors?.length || response.captcha_key || response.type === "captcha_required") {
          throw new Error("Discord требует ручного получения награды или CAPTCHA.");
        }
        completed.add(questId);
        claimed++;
        log(`Награда получена — ${nameOf(q)}`, "success");
        emitActiveView({ done: claimed });
      } catch (error) {
        if (active) {
          const text = errorText(error);
          const name = nameOf(quests.getQuest(questId) || quest);
          if (text.includes("260008")) {
            if (!unavailable.has(questId)) {
              unavailable.add(questId);
              log(`${name} — квест недоступен в Discord`, "warn");
            }
            retry.set(questId, Date.now() + 3600000);
          } else {
            log(`${name} — ${text.slice(0, 300)}`, "warn");
            retry.set(questId, Date.now() + 300000);
          }
        }
      } finally {
        running.delete(questId);
        taskAbort.delete(questId);
        activeTasks.delete(questId);
        emitActiveView();
      }
    }

    while (active) {
      await checkNewQuests();
      skipAllRequested = false;
      const list = [...quests.quests.values()].filter(quest => !unavailable.has(quest.id) && new Date(quest.config.expiresAt).getTime() > Date.now());
      const supported = list.filter(taskOf);
      if (!supported.length && !noQuestsLogged) {
        noQuestsLogged = true;
        log("Доступных квестов нет. Discord не выдаёт новые задания.", "info");
      } else if (supported.length) {
        noQuestsLogged = false;
      }

      const questStates = supported.slice(0, 100).map(quest => ({
        id: quest.id,
        name: nameOf(quest),
        type: taskOf(quest).type,
        state: quest.userStatus?.claimedAt || completed.has(quest.id) ? "Получено"
          : running.has(quest.id) ? "Выполняется"
          : quest.userStatus?.completedAt ? "Готово"
          : "Ожидает"
      }));
      emit({ view: { total: supported.length, done: claimed, quests: questStates } });
      emitActiveView();

      // Pick quests that are ready to process
      const eligible = supported.filter(q =>
        !running.has(q.id) &&
        !q.userStatus?.claimedAt &&
        !completed.has(q.id) &&
        (retry.get(q.id) || 0) <= Date.now() &&
        (q.userStatus?.enrolledAt || !noNewQuests)
      );

      // Launch up to maxConcurrent tasks, respecting running count
      const slotsAvailable = Math.max(0, maxConcurrent() - running.size);
      const toLaunch = eligible.slice(0, slotsAvailable);

      if (toLaunch.length > 0) {
        // Launch concurrently; don't await all - let them run in background
        for (const q of toLaunch) {
          processQuest(q); // fire-and-forget; processQuest manages running set
        }
      }

      // Wait a bit before next scheduling tick. If tasks are running, check more frequently.
      if (running.size > 0) {
        await sleep(3000);
      } else if (eligible.length === 0) {
        // Nothing to do now - wait for retry timers or new quests
        const nextRetry = eligible.length === 0
          ? Math.min(...supported.map(q => retry.get(q.id) || Infinity).filter(t => t > Date.now()), Date.now() + 20000)
          : Date.now() + 20000;
        const waitMs = Math.max(3000, Math.min(20000, (isFinite(nextRetry) ? nextRetry : Date.now() + 20000) - Date.now()));
        await sleep(waitMs);
      } else {
        await sleep(2000);
      }
    }
  } catch (error) {
    if (!active) return;
    releaseCurrent();
    active = false;
    try { onStopCleanup(); } catch { /* ignore */ }
    status.phase = "error";
    status.error = String(error.message || error);
    log(status.error, "error");
    emit({ view: { phase: "error", current: null, error: status.error, activeTasks: [] } });
  }
})();
