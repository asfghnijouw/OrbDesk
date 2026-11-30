(async () => {
  window.__orbDeskEngine?.stop();
  let active = true;
  let skipRequested = false;
  let releaseCurrent = () => {};
  let claimed = 0;
  const status = { phase: "initializing", error: null };
  const emit = event => console.log("ORBDESK_EVENT " + JSON.stringify(event));
  const log = (message, level = "info") => emit({ message, level });
  const sleep = async milliseconds => {
    const end = Date.now() + milliseconds;
    while (active && Date.now() < end) await new Promise(resolve => setTimeout(resolve, Math.min(500, end - Date.now())));
  };
  window.__orbDeskEngine = {
    status() { return { ...status }; },
    stop() {
      active = false;
      status.phase = "idle";
      releaseCurrent();
      emit({ view: { phase: "idle", current: null } });
    },
    skip() { skipRequested = true; }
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

    async function work(quest, task) {
      const { type, target } = task;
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
      releaseCurrent = release;
      skipRequested = false;
      function report(value) {
        if (!active) return;
        if (Number.isFinite(value) && value > progress) { progress = value; lastChange = Date.now(); }
        emit({ view: { current: name, type, progress: Math.min(100, Math.round(progress / target * 100)), seconds: Math.floor(progress), target } });
      }
      let streamKey;
      try {
        if (/^PLAY_ON_DESKTOP/.test(type)) {
          if (!games || typeof games.getDebugRunningGame !== "function") throw new Error("Обработчик игры недоступен в этой версии клиента.");
          const previous = games.getDebugRunningGame();
          const pid = 1000 + Math.floor(Math.random() * 30000);
          const game = { id: applicationId, name: quest.config.application?.name || name, exeName: "quest.exe", exePath: `c:/orbdesk/${applicationId}/quest.exe`, cmdLine: "", pid, pidPath: [pid], hidden: false, isLauncher: false, start: Date.now(), lastFocused: Math.floor(Date.now() / 1000) };
          dispatcher.dispatch({ type: "RUNNING_GAME_SET_DEBUG_GAME", game });
          cleanups.push(() => {
            if (games.getDebugRunningGame() === game) dispatcher.dispatch({ type: "RUNNING_GAME_SET_DEBUG_GAME", game: previous ?? null });
          });
        }
        if (type === "STREAM_ON_DESKTOP") {
          if (!streaming) throw new Error("Модуль трансляций недоступен.");
          const original = streaming.getStreamerActiveStreamMetadata;
          const replacement = () => ({ id: applicationId, pid: 1000, sourceName: null });
          streaming.getStreamerActiveStreamMetadata = replacement;
          cleanups.push(() => { if (streaming.getStreamerActiveStreamMetadata === replacement) streaming.getStreamerActiveStreamMetadata = original; });
          const listener = event => {
            if (event.questId && event.questId !== quest.id) return;
            report(event.userStatus?.progress?.[type]?.value ?? event.userStatus?.streamProgressSeconds);
          };
          dispatcher.subscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", listener);
          cleanups.push(() => dispatcher.unsubscribe("QUESTS_SEND_HEARTBEAT_SUCCESS", listener));
          log("Для квеста с трансляцией включи показ экрана в голосовом канале.", "warn");
        }
        if (type === "PLAY_ACTIVITY") {
          const channelId = channels?.getSortedPrivateChannels?.()?.[0]?.id ?? Object.values(guildChannels?.getAllGuilds?.() || {}).find(guild => guild?.VOCAL?.length)?.VOCAL?.[0]?.channel?.id;
          if (!channelId) throw new Error("Для активности не найден канал.");
          streamKey = `call:${channelId}:1`;
        }
        report(progress);
        while (active && !skipRequested && progress < target) {
          if (Date.now() > deadline || Date.now() - lastChange > 180000) throw new Error("Три минуты без подтверждённого прогресса. Квест отложен.");
          if (type.startsWith("WATCH_VIDEO")) {
            const next = Math.min(target, progress + 7);
            await sleep((next - progress) * 1000);
            if (!active || skipRequested) break;
            const response = await request("post", `/quests/${quest.id}/video-progress`, { timestamp: next });
            if (response.completed_at) report(target);
            else report(next);
          } else if (type === "STREAM_ON_DESKTOP") {
            await sleep(2000);
          } else {
            await sleep(20000);
            if (!active || skipRequested) break;
            const body = streamKey ? { stream_key: streamKey, terminal: false } : { application_id: applicationId, terminal: false };
            const response = await request("post", `/quests/${quest.id}/heartbeat`, body);
            report(response.progress?.[type]?.value);
            if (response.completed_at) report(target);
          }
        }
        if (!active || skipRequested) return false;
        if (streamKey) await request("post", `/quests/${quest.id}/heartbeat`, { stream_key: streamKey, terminal: true });
        return progress >= target;
      } finally {
        release();
        if (releaseCurrent === release) releaseCurrent = () => {};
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
    while (active) {
      await checkNewQuests();
      const list = [...quests.quests.values()].filter(quest => !unavailable.has(quest.id) && new Date(quest.config.expiresAt).getTime() > Date.now());
      const supported = list.filter(taskOf);
      if (!supported.length && !noQuestsLogged) {
        noQuestsLogged = true;
        log("Доступных квестов нет. Discord не выдаёт новые задания.", "info");
      } else if (supported.length) {
        noQuestsLogged = false;
      }
      emit({ view: { total: supported.length, done: claimed, quests: supported.slice(0, 100).map(quest => ({ id: quest.id, name: nameOf(quest), type: taskOf(quest).type, state: quest.userStatus?.claimedAt || completed.has(quest.id) ? "Получено" : quest.userStatus?.completedAt ? "Готово" : "Ожидает" })) } });
      for (let quest of supported) {
        if (!active) break;
        if (quest.userStatus?.claimedAt || completed.has(quest.id) || (retry.get(quest.id) || 0) > Date.now()) continue;
        if (!quest.userStatus?.enrolledAt && noNewQuests) continue;
        try {
          if (!quest.userStatus?.enrolledAt) {
            log(`Принимаю ${nameOf(quest)}`);
            await request("post", `/quests/${quest.id}/enroll`, { location: 11 });
            await sleep(2000);
            if (!active) break;
            quest = quests.getQuest(quest.id) || quest;
          }
          let ready = Boolean(quest.userStatus?.completedAt);
          if (!ready) ready = await work(quest, taskOf(quest));
          if (!active) break;
          if (!ready) { retry.set(quest.id, Date.now() + 300000); continue; }
          const response = await request("post", `/quests/${quest.id}/claim-reward`, { location: 11, platform: 4 });
          if (!active) break;
          if (response.errors?.length || response.captcha_key || response.type === "captcha_required") throw new Error("Discord требует ручного получения награды или CAPTCHA.");
          completed.add(quest.id);
          claimed++;
          log(`Награда получена — ${nameOf(quest)}`, "success");
          emit({ view: { done: claimed, progress: 100 } });
        } catch (error) {
          if (active) {
            const text = errorText(error);
            if (text.includes("260008")) {
              if (!unavailable.has(quest.id)) {
                unavailable.add(quest.id);
                log(`${nameOf(quest)} — квест недоступен в Discord`, "warn");
              }
              retry.set(quest.id, Date.now() + 3600000);
            } else {
              log(`${nameOf(quest)} — ${text.slice(0, 300)}`, "warn");
              retry.set(quest.id, Date.now() + 300000);
            }
          }
        }
      }
      if (active) emit({ view: { current: null, progress: 0 } });
      await sleep(20000);
    }
  } catch (error) {
    if (!active) return;
    releaseCurrent();
    active = false;
    status.phase = "error";
    status.error = String(error.message || error);
    log(status.error, "error");
    emit({ view: { phase: "error", current: null, error: status.error } });
  }
})();
