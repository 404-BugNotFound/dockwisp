import { contextBridge, ipcRenderer, webUtils } from "electron";

/** Shared bridge for the small tool windows (color, QR, regex/JSON, notes, env, rename). */
contextBridge.exposeInMainWorld("tool", {
  onState: (callback: (state: Record<string, unknown>) => void) =>
    ipcRenderer.on("tool:state", (_event, state: Record<string, unknown>) => callback(state)),
  onTheme: (callback: (theme: "light" | "dark") => void) =>
    ipcRenderer.on("tool:theme", (_event, theme: "light" | "dark") => callback(theme)),
  onProgress: (callback: (progress: Record<string, unknown>) => void) =>
    ipcRenderer.on("tool:progress", (_event, progress: Record<string, unknown>) => callback(progress)),
  invoke: (method: string, payload?: unknown): Promise<unknown> =>
    ipcRenderer.invoke("tool:invoke", method, payload),
  pathsForFiles: (files: File[]): string[] =>
    files.map((file) => webUtils.getPathForFile(file)).filter(Boolean),
  close: () => ipcRenderer.send("tool:close"),
  minimize: () => ipcRenderer.send("tool:minimize"),
});
