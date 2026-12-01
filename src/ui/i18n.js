/* UI-only localization. Quest processing is independent of the selected language. */
const OrbI18n = (() => {
  const english = {
    "Настройки": "Settings", "Язык интерфейса": "Interface language", "Язык": "Language",
    "Язык сохраняется автоматически. Перезапуск не требуется.": "Your language is saved automatically. No restart needed.", "Готово": "Done",
    "Справка": "Help", "Как подключиться": "How to connect", "Свернуть": "Minimize", "Закрыть": "Close",
    "Квесты Discord": "Discord Quests", "Всё для текущего сеанса — в одном окне.": "Your entire session, in one window.",
    "Готов к подключению": "Ready to connect", "Подключение": "Connecting", "Работает": "Running", "Требуется внимание": "Needs attention",
    "Разделы": "Sections", "Обзор": "Overview", "Журнал": "Journal", "Текущий квест": "Current quest",
    "Активные задания": "Active tasks", "Нет активных заданий": "No active tasks", "активно": "active", "Параллельно": "In parallel",
    "Готов к запуску": "Ready to start", "Нажми «Начать». При необходимости Discord перезапустится для подключения.": "Click Start. Discord will restart if needed to enable the connection.",
    "Начать": "Start", "Остановить": "Stop", "Пропустить": "Skip", "выполнено": "complete", "подключение": "connecting",
    "Прогресс квеста": "Quest progress", "Квестов найдено": "Quests found", "Наград получено": "Rewards claimed", "Время сеанса": "Session time",
    "Очередь квестов": "Quest queue", "Не подключено": "Not connected", "Квесты появятся после подключения": "Connect to load your quests",
    "Доступные задания загрузятся из Discord.": "Available tasks will be loaded from Discord.", "Последние события": "Recent events",
    "Весь журнал ↗": "Full journal ↗", "Ожидаю начало сеанса": "Waiting for your session", "Здесь будут подключение, прогресс и результаты.": "Connection updates, progress and results appear here.",
    "Фильтр событий": "Event filter", "Все события": "All events", "Предупреждения и ошибки": "Warnings and errors", "Копировать": "Copy", "Очистить": "Clear",
    "Журнал событий": "Event journal", "Событий пока нет.": "No events yet.", "Подключение к Discord": "Connecting to Discord",
    "Открой настольный Discord и войди в аккаунт. Нажми «Начать».": "Open the Discord desktop app, sign in and click Start.",
    "При необходимости клиент перезапустится с локальным отладочным портом. Приложение автоматически дождётся загрузки и входа в аккаунт. Повторное нажатие не требуется.": "If needed, Discord restarts with a local debugging port. OrbDesk automatically waits for loading and sign-in. You do not need to click Start again.",
    "Оставь OrbDesk открытым во время работы. «Остановить» завершает сеанс. Для квестов с трансляцией может понадобиться реальный показ экрана. CAPTCHA выполняется в Discord вручную.": "Keep OrbDesk open during the session. Stop ends processing. Streaming quests may require a real screen share. Complete any CAPTCHA manually in Discord.",
    "Понятно": "Got it", "Не удалось запустить": "Could not start", "Ожидаю Discord": "Waiting for Discord", "Ищу доступные квесты": "Looking for available quests",
    "Причина ошибки указана в журнале.": "Check the journal for error details.", "Дождись полной загрузки клиента и входа в аккаунт.": "Wait for the client to finish loading and sign in.",
    "Новые задания проверяются каждые 20 секунд.": "New quests are checked between processing passes, every 20 seconds.",
    "Доступных квестов пока нет. Поиск продолжится автоматически.": "No quests available yet. Discovery will continue automatically.",
    "Получено": "Claimed", "Готово": "Done", "Ожидает": "Waiting", "Квест": "Quest",
    "Настольный Discord не найден.": "Discord desktop app was not found.", "Discord отключился.": "Discord disconnected.",
    "Discord перезапускает окно. Ожидаю загрузки…": "Discord is restarting its window. Waiting for it to load…",
    "Соединение с Discord закрыто. Подключись повторно.": "The Discord connection closed. Connect again.",
    "Соединение с Discord закрыто. Можно подключиться повторно.": "The Discord connection closed. You can connect again.",
    "Истекло время подключения.": "The connection timed out.", "Ошибка локального WebSocket.": "Local WebSocket connection failed.",
    "Нет подключения к Discord.": "Not connected to Discord.", "Ошибка выполнения в Discord.": "An error occurred inside Discord.",
    "Ожидаю загрузки Discord и входа в аккаунт…": "Waiting for Discord to load and for you to sign in…",
    "Discord обновляет окно. Повторяю подключение…": "Discord is reloading its window. Reconnecting…",
    "Движок квестов не запустился.": "The quest engine did not start.", "Ожидаю полной загрузки Discord…": "Waiting for Discord to finish loading…",
    "Discord не завершил загрузку за 3 минуты. Проверь вход в аккаунт и подключение к сети.": "Discord did not finish loading within 3 minutes. Check your sign-in and network connection.",
    "Подготавливаю подключение к Discord…": "Preparing the Discord connection…",
    "Перезапускаю Discord. Дождись загрузки клиента и входа в аккаунт.": "Restarting Discord. Wait for it to load and sign in.",
    "Перезапускаю Discord для локального подключения.": "Restarting Discord to enable the local connection.",
    "Discord не открыл локальный порт. Проверь, что клиент загрузился и аккаунт авторизован.": "Discord did not open its local port. Check that the client has loaded and you are signed in.",
    "Подключение и запуск движка подтверждены.": "Connection and quest engine startup confirmed.", "Недопустимый отправитель IPC.": "Invalid IPC sender.",
    "хранилище квестов (getQuest)": "quest store (getQuest)", "диспетчер событий": "event dispatcher", "Ожидаю входа в аккаунт Discord.": "Waiting for you to sign in to Discord.",
    "Время ожидания истекло.": "The wait timed out.", "Остановлено": "Stopped", "Недопустимый путь запроса.": "Invalid request path.",
    "У квеста отсутствует цель.": "The quest has no valid target.", "Обработчик игры недоступен в этой версии клиента.": "The game handler is unavailable in this client version.",
    "Модуль трансляций недоступен.": "The streaming module is unavailable.", "Для квеста с трансляцией включи показ экрана в голосовом канале.": "For this streaming quest, start a screen share in a voice channel.",
    "Для активности не найден канал.": "No channel was found for the activity.", "Три минуты без подтверждённого прогресса. Квест отложен.": "No confirmed progress for three minutes. The quest has been deferred.",
    "Подключено. Ищу доступные квесты.": "Connected. Looking for available quests.", "Discord требует ручного получения награды или CAPTCHA.": "Discord requires a manual reward claim or CAPTCHA."
  };
  let language = "en";
  try { if (localStorage.getItem("orbdesk.language") === "ru") language = "ru"; } catch { /* Defaults still work without storage. */ }
  function t(value) {
    const text = String(value ?? "");
    if (language === "ru") return text;
    if (Object.hasOwn(english, text)) return english[text];
    let match;
    if ((match = text.match(/^(\d+) из (\d+) секунд подтверждённого прогресса$/))) return `${match[1]} of ${match[2]} seconds of confirmed progress`;
    if ((match = text.match(/^(\d+) в списке$/))) return `${match[1]} in queue`;
    if ((match = text.match(/^Принимаю (.+)$/s))) return `Accepting ${match[1]}`;
    if ((match = text.match(/^Награда получена — (.+)$/s))) return `Reward claimed — ${match[1]}`;
    if ((match = text.match(/^Discord ответил HTTP (.+)$/))) return `Discord returned HTTP ${match[1]}`;
    if ((match = text.match(/^Таймаут (.+)$/))) return `Timed out: ${match[1]}`;
    if ((match = text.match(/^Discord загружается\. Ожидаю модули: (.+)\.( Время ожидания истекло\.)?$/))) {
      return `Discord is loading. Waiting for modules: ${match[1].split(", ").map(t).join(", ")}.${match[2] ? " The wait timed out." : ""}`;
    }
    if (text.endsWith(" Время ожидания истекло.")) return t(text.slice(0, -" Время ожидания истекло.".length)) + " The wait timed out.";
    const separator = text.lastIndexOf(" — ");
    if (separator >= 0) return text.slice(0, separator + 3) + t(text.slice(separator + 3));
    return text; // Preserve quest names and external diagnostics verbatim.
  }
  const nodes = [];
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  while (walker.nextNode()) {
    const node = walker.currentNode;
    if (!node.parentElement.closest("script, option") && node.textContent.trim()) nodes.push([node, node.textContent]);
  }
  const attributes = [];
  for (const node of document.querySelectorAll("[aria-label], [title]")) {
    for (const name of ["aria-label", "title"]) if (node.hasAttribute(name)) attributes.push([node, name, node.getAttribute(name)]);
  }
  function apply() {
    document.documentElement.lang = language;
    for (const [node, original] of nodes) {
      const core = original.trim();
      node.textContent = original.replace(core, t(core));
    }
    for (const [node, name, original] of attributes) node.setAttribute(name, t(original));
    document.getElementById("language-select").value = language;
  }
  function setLanguage(value) {
    if (!["en", "ru"].includes(value)) return;
    language = value;
    try { localStorage.setItem("orbdesk.language", language); } catch { /* Apply for this session even if saving fails. */ }
    apply();
  }
  apply();
  return { t, setLanguage, get language() { return language; } };
})();
