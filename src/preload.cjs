const { contextBridge, ipcRenderer } = require("electron");

contextBridge.exposeInMainWorld("desk", {
  snapshot: () => ipcRenderer.invoke("desk:snapshot"),
  start: () => ipcRenderer.invoke("desk:start"),
  stop: () => ipcRenderer.invoke("desk:stop"),
  copy: text => ipcRenderer.invoke("desk:copy", text),
  minimize: () => ipcRenderer.invoke("desk:minimize"),
  close: () => ipcRenderer.invoke("desk:close"),
  onView: callback => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("desk:view", handler);
    return () => ipcRenderer.removeListener("desk:view", handler);
  },
  onLog: callback => {
    const handler = (_event, data) => callback(data);
    ipcRenderer.on("desk:log", handler);
    return () => ipcRenderer.removeListener("desk:log", handler);
  },
  skip: async questId => {
    const result = await ipcRenderer.invoke("desk:skip", questId);
    return result;
  },
  setConcurrency: async n => {
    const result = await ipcRenderer.invoke("desk:setConcurrency", n);
    return result;
  }
});
