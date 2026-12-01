const { EventEmitter } = require("node:events");

class DesktopConnection extends EventEmitter {
  constructor(url) {
    super();
    this.socket = new WebSocket(url);
    this.pending = new Map();
    this.nextId = 0;
    this.socket.onmessage = (event) => this.receive(event.data);
    this.socket.onclose = () => this.finish(new Error("Discord отключился."));
    this.socket.onerror = () => this.finish(new Error("Соединение с Discord потеряно."));
  }

  ready() {
    if (this.socket.readyState === WebSocket.OPEN) return Promise.resolve();
    return new Promise((resolve, reject) => {
      this.socket.onopen = resolve;
      this.socket.onerror = () => reject(new Error("Не удалось подключиться к Discord."));
    });
  }

  finish(error) {
    for (const request of this.pending.values()) clearTimeout(request.timer);
    this.pending.clear();
    this.emit("close", error);
  }

  receive(data) {
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message.method === "Inspector.detached") {
      this.finish(new Error(message.params?.reason || "Discord перезапустил страницу."));
      return;
    }
    if (message.method) {
      this.emit("event", message);
      return;
    }
    const request = this.pending.get(message.id);
    if (!request) return;
    clearTimeout(request.timer);
    this.pending.delete(message.id);
    if (message.error) request.reject(new Error(message.error.message));
    else request.resolve(message.result);
  }

  send(method, params, sessionId) {
    if (this.socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(new Error("Соединение с Discord закрыто."));
    }
    const id = ++this.nextId;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`Таймаут ${method}`));
      }, 15000);
      this.pending.set(id, { resolve, reject, timer });
      this.socket.send(JSON.stringify({ id, method, params, sessionId }));
    });
  }

  async evaluate(expression, options = {}) {
    let result;
    try {
      result = await this.send(
        "Runtime.evaluate",
        {
          expression,
          awaitPromise: Boolean(options.awaitPromise),
          returnByValue: true,
          replMode: true,
        },
        options.sessionId
      );
    } catch (error) {
      if (options.allowContextLoss && /context/i.test(error.message || "")) return undefined;
      throw error;
    }
    const details = result.exceptionDetails;
    if (details) {
      const description =
        details.exception?.description || details.exception?.value || details.text || "Ошибка выполнения.";
      const error = new Error(String(description).slice(0, 500));
      if (options.allowContextLoss && /context/i.test(error.message)) return undefined;
      throw error;
    }
    return result.result?.value;
  }

  close() {
    try {
      this.socket.close();
    } catch { /* ignore */ }
  }
}

module.exports = { DesktopConnection };
