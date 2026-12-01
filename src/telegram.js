const https = require("node:https");

function createTelegram(config, logger) {
  const token = (config.telegramBotToken || "").trim();
  const chatId = (config.telegramChatId || "").trim();
  const enabled = Boolean(token && chatId);
  let lastSent = new Map(); // dedupe key -> timestamp
  const DEDUPE_MS = 30000;

  if (!enabled) {
    logger.warn("Telegram уведомления не настроены (TELEGRAM_BOT_TOKEN / TELEGRAM_CHAT_ID).");
  } else {
    logger.info("Telegram уведомления включены.");
  }

  function send(text, options = {}) {
    if (!enabled) return Promise.resolve(false);
    const dedupeKey = options.dedupeKey;
    if (dedupeKey) {
      const now = Date.now();
      const prev = lastSent.get(dedupeKey);
      if (prev && now - prev < DEDUPE_MS) return Promise.resolve(false);
      lastSent.set(dedupeKey, now);
      // prune old entries
      if (lastSent.size > 200) {
        for (const [k, v] of lastSent) if (now - v > DEDUPE_MS) lastSent.delete(k);
      }
    }
    const payload = JSON.stringify({
      chat_id: chatId,
      text: String(text).slice(0, 4096),
      disable_web_page_preview: true,
    });
    return new Promise((resolve) => {
      const req = https.request(
        {
          hostname: "api.telegram.org",
          path: `/bot${token}/sendMessage`,
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "Content-Length": Buffer.byteLength(payload),
          },
          timeout: 10000,
        },
        (res) => {
          let body = "";
          res.on("data", (c) => (body += c));
          res.on("end", () => {
            if (res.statusCode >= 200 && res.statusCode < 300) {
              resolve(true);
            } else {
              logger.warn(`Telegram send failed: HTTP ${res.statusCode} ${body.slice(0, 200)}`);
              resolve(false);
            }
          });
        }
      );
      req.on("timeout", () => { req.destroy(); logger.warn("Telegram send timeout"); resolve(false); });
      req.on("error", (err) => { logger.warn(`Telegram send error: ${err.message}`); resolve(false); });
      req.write(payload);
      req.end();
    });
  }

  async function notifyCaptcha(questName, detail) {
    const msg = [
      "⚠️ Требуется CAPTCHA / ручное действие",
      questName ? `Квест: ${questName}` : null,
      detail ? `Детали: ${detail}` : null,
      "",
      "Открой Discord и реши CAPTCHA или забери награду вручную.",
    ].filter(Boolean).join("\n");
    return send(msg, { dedupeKey: `captcha:${questName || "unknown"}` });
  }

  async function notifyQuestCompleted(questName, claimedCount) {
    const msg = [
      "✅ Квест выполнен и награда получена",
      questName ? `Квест: ${questName}` : null,
      typeof claimedCount === "number" ? `Всего наград за сессию: ${claimedCount}` : null,
    ].filter(Boolean).join("\n");
    return send(msg);
  }

  async function notifyError(error, context) {
    const msg = [
      "❌ OrbDesk ошибка",
      context ? `Контекст: ${context}` : null,
      `Ошибка: ${String(error).slice(0, 500)}`,
    ].filter(Boolean).join("\n");
    return send(msg, { dedupeKey: `error:${context || String(error).slice(0, 100)}` });
  }

  async function notifyStarted() {
    return send("🚀 OrbDesk запущен на сервере и ищет квесты.", { dedupeKey: "started" });
  }

  async function notifyStopped(reason) {
    const msg = ["🛑 OrbDesk остановлен", reason ? `Причина: ${reason}` : null].filter(Boolean).join("\n");
    return send(msg, { dedupeKey: "stopped" });
  }

  return { enabled, send, notifyCaptcha, notifyQuestCompleted, notifyError, notifyStarted, notifyStopped };
}

module.exports = { createTelegram };
