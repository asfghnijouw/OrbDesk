const t = OrbI18n.t;
let lastView = { phase: "idle" };
let selectedPanel = "overview";
const element = id => document.getElementById(id);
let sessionStart = null;
let sessionEnded = null;
let filter = "all";
const logs = [];
const labels = { idle: "Готов к подключению", connecting: "Подключение", running: "Работает", error: "Требуется внимание" };
function render(view) {
  lastView = view;
  const connecting = view.phase === "connecting";
  const busy = connecting || view.phase === "running";
  if (view.startedAt && view.startedAt !== sessionStart) { sessionStart = view.startedAt; sessionEnded = null; }
  if (view.endedAt) sessionEnded = view.endedAt;
  if (!view.startedAt && view.phase === "idle") { sessionStart = null; sessionEnded = null; }
  const failed = view.phase === "error";
  const activeTasks = Array.isArray(view.activeTasks) ? view.activeTasks : [];
  const multi = activeTasks.length > 1;

  element("connection-dot").className = failed ? "error" : busy ? "connecting" : view.phase === "idle" ? "" : "ready";
  element("state").textContent = t(labels[view.phase] || view.phase);
  element("start").disabled = busy;
  element("stop").disabled = !busy && view.phase !== "error";
  element("skip").disabled = view.phase !== "running" || (!view.current && activeTasks.length === 0);
  const elapsed = sessionStart ? (sessionEnded || Date.now()) - sessionStart : 0;
  const hero = element("current").closest(".hero");
  hero.classList.toggle("error", failed);
  hero.classList.toggle("connecting", connecting);
  hero.classList.toggle("active", view.phase === "running");

  const primary = activeTasks[0] || null;
  const showView = Object.assign({}, view);
  if (failed) {
    element("current").textContent = t("Не удалось запустить");
    element("detail").textContent = t("Подключение остановлено");
    element("hint").textContent = t(view.error || "Смотри журнал для подробностей.");
  } else if (connecting) {
    element("current").textContent = t("Ожидаю Discord");
    element("detail").textContent = t("Проверяю подключение");
    element("hint").textContent = t(view.detail || "Discord запускается. Если требуется вход, сделай это в окне Discord.");
  } else if (multi) {
    element("current").textContent = t("Активные задания");
    element("detail").textContent = `${activeTasks.length} ${t("активно")}`;
    showView.progress = Math.round(activeTasks.reduce((s, x) => s + (x.progress || 0), 0) / activeTasks.length);
    const names = activeTasks.map(x => x.name).slice(0, 3).join(", ");
    element("hint").textContent = names + (activeTasks.length > 3 ? "…" : "");
  } else if (primary) {
    element("current").textContent = t(primary.name || view.current || "Готов к запуску");
    element("detail").textContent = t(primary.detail || "Выполняется автоматически");
    element("hint").textContent = t("OrbDesk сам завершит этот квест и перейдёт к следующему.");
    showView.progress = primary.progress;
  } else if (view.current) {
    element("current").textContent = t(view.current);
    element("detail").textContent = t("Выполняется автоматически");
    element("hint").textContent = t("OrbDesk сам завершит этот квест и перейдёт к следующему.");
  } else {
    element("current").textContent = t("Готов к запуску");
    element("detail").textContent = t("Текущий прогресс");
    element("hint").textContent = t("Нажми «Начать». При необходимости Discord запустится автоматически и потребуется вход в аккаунт.");
  }

  const progress = failed ? 0 : Math.max(0, Math.min(100, Math.round(showView.progress || 0)));
  element("percent").textContent = t(`${progress}%`);
  element("bar").style.width = `${progress}%`;
  element("bar").setAttribute("aria-valuenow", String(progress));
  element("progress").value = progress;
  element("progress").setAttribute("aria-valuetext", `${progress}%`);
  element("total").textContent = t(busy || view.phase === "error" ? view.total ?? 0 : "—");
  element("done").textContent = t(view.done || 0);

  const tasksSection = element("active-tasks-section");
  const tasksList = element("active-tasks");
  if (tasksSection && tasksList) {
    if (multi) {
      tasksSection.style.display = "";
      element("active-tasks-count").textContent = String(activeTasks.length);
      tasksList.replaceChildren();
      for (const task of activeTasks) {
        const row = document.createElement("div");
        row.className = "active-task-row";
        const info = document.createElement("div");
        info.className = "active-task-info";
        const name = document.createElement("strong");
        name.textContent = t(task.name);
        const meta = document.createElement("span");
        meta.className = "active-task-meta";
        const pct = Math.max(0, Math.min(100, Math.round(task.progress || 0)));
        meta.textContent = pct + "%" + (task.detail ? " · " + t(task.detail) : "");
        info.append(name, meta);
        const barWrap = document.createElement("div");
        barWrap.className = "active-task-bar";
        const bar = document.createElement("div");
        bar.className = "active-task-bar-fill";
        bar.style.width = pct + "%";
        barWrap.append(bar);
        row.append(info, barWrap);
        tasksList.append(row);
      }
    } else {
      tasksSection.style.display = "none";
      tasksList.replaceChildren();
    }
  }

  if (view.quests) {
    const list = element("quests");
    list.replaceChildren();
    element("queue-count").textContent = t(`${view.quests.length} в списке`);
    for (const quest of view.quests) {
      const row = document.createElement("div"); row.className = "quest";
      const description = document.createElement("div");
      const name = document.createElement("strong"); name.textContent = t(quest.name);
      const type = document.createElement("span"); type.textContent = t(quest.type);
      description.append(name, type);
      const status = document.createElement("span"); status.textContent = t(quest.state);
      row.append(description, status); list.append(row);
    }
    if (!view.quests.length) {
      const empty = document.createElement("p"); empty.className = "empty";
      empty.textContent = t("Доступных квестов пока нет. Поиск продолжится автоматически.");
      list.append(empty);
    }
  }
}

function renderLogs() {
  const list = element("logs"); list.replaceChildren();
  for (const item of logs) if (filter === "all" || ["warn", "error"].includes(item.level)) list.append(logRow(item));
  if (!list.children.length) { const empty = document.createElement("p"); empty.className = "empty"; empty.textContent = t("Событий пока нет."); list.append(empty); }
  list.scrollTop = list.scrollHeight;
  const recent = element("recent-logs"); recent.replaceChildren();
  for (const item of logs.slice(-5).reverse()) recent.append(logRow(item));
  if (!logs.length) { const empty = document.createElement("p"); empty.className = "empty"; empty.textContent = t("Ожидаю начало сеанса"); recent.append(empty); }
}
function appendLog(item) { logs.push(item); if (logs.length > 400) logs.shift(); renderLogs(); }
function action(callback) { return async () => { try { await callback(); } catch (error) { appendLog({ time: Date.now(), level: "error", message: error.message }); } }; }
function selectPanel(selected) {
  selectedPanel = selected;
  for (const panel of document.querySelectorAll(".panel")) panel.hidden = panel.id !== selected;
  for (const item of document.querySelectorAll(".nav")) item.classList.toggle("active", item.dataset.panel === selected);
  element("heading").textContent = t(selected === "journal" ? "Журнал событий" : "Квесты Discord");
}
element("settings").addEventListener("click", () => element("settings-dialog").showModal());
element("close-settings").addEventListener("click", () => element("settings-dialog").close());
element("language-select").addEventListener("change", event => {
  OrbI18n.setLanguage(event.target.value);
  render(lastView);
  renderLogs();
  selectPanel(selectedPanel);
});
element("start").addEventListener("click", action(() => window.desk.start()));
element("stop").addEventListener("click", action(() => window.desk.stop()));
element("skip").addEventListener("click", action(() => window.desk.skip()));
element("minimize").addEventListener("click", action(() => window.desk.minimize()));
element("close-window").addEventListener("click", action(() => window.desk.close()));
element("copy-logs").addEventListener("click", action(() => window.desk.copy(logs.map(item => `${new Date(item.time).toLocaleTimeString(OrbI18n.language)} ${t(item.message)}`).join("\n"))));
element("clear").addEventListener("click", () => { logs.length = 0; renderLogs(); });
element("help").addEventListener("click", () => element("help-dialog").showModal());
element("close-help").addEventListener("click", () => element("help-dialog").close());
element("show-journal").addEventListener("click", () => selectPanel("journal"));
for (const button of document.querySelectorAll(".nav")) button.addEventListener("click", () => selectPanel(button.dataset.panel));
for (const button of document.querySelectorAll(".filter")) button.addEventListener("click", () => {
  filter = button.dataset.filter;
  for (const item of document.querySelectorAll(".filter")) item.classList.toggle("active", item === button);
  renderLogs();
});
setInterval(() => {
  if (!sessionStart) return;
  const seconds = Math.max(0, Math.floor(((sessionEnded || Date.now()) - sessionStart) / 1000));
  element("elapsed").textContent = t(`${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`);
}, 1000);
window.desk.onView(render);
window.desk.onLog(appendLog);
window.desk.snapshot().then(snapshot => {
  render(snapshot.view);
  for (const item of snapshot.messages) appendLog(item);
  element("version").textContent = t(`v${snapshot.version}`);
}).catch(error => appendLog({ time: Date.now(), message: error.message, level: "error" }));
