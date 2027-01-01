import { contextBridge, ipcRenderer, webUtils } from "electron";

contextBridge.exposeInMainWorld("dockwisp", {
  search: (input: unknown) => ipcRenderer.invoke("launcher:search", input),
  searchDiagnostic: (payload: unknown) => ipcRenderer.send("launcher:search-diagnostic", payload),
  execute: (id: string) => ipcRenderer.invoke("launcher:execute", id),
  copyPlainText: (text: string) => ipcRenderer.invoke("launcher:copy-plain-text", text),
  hide: () => ipcRenderer.send("launcher:hide"),
  setSettingsKeepOpen: (keepOpen: boolean) =>
    ipcRenderer.send("launcher:set-settings-keep-open", keepOpen),
  getSettings: () => ipcRenderer.invoke("settings:get"),
  updateSettings: (settings: unknown) => ipcRenderer.invoke("settings:update", settings),
  addPluginDirectory: () => ipcRenderer.invoke("launcher:add-plugin-directory"),
  installPluginPackage: () => ipcRenderer.invoke("launcher:install-plugin-package"),
  addCustomItem: () => ipcRenderer.invoke("launcher:add-custom-item"),
  addCustomDirectory: () => ipcRenderer.invoke("launcher:add-custom-directory"),
  /** Resolves to the chosen ffmpeg.exe path, or null when cancelled. */
  pickFfmpegPath: () => ipcRenderer.invoke("settings:pick-ffmpeg-path"),
  listCustomItems: () => ipcRenderer.invoke("launcher:list-custom-items"),
  removeCustomItem: (filePath: string) =>
    ipcRenderer.invoke("launcher:remove-custom-item", filePath),
  refresh: () => ipcRenderer.invoke("launcher:refresh"),
  clearUsage: () => ipcRenderer.invoke("usage:clear"),
  resetPosition: () => ipcRenderer.invoke("launcher:reset-position"),
  listPlugins: () => ipcRenderer.invoke("plugins:list"),
  listQuickToggles: () => ipcRenderer.invoke("toggles:list"),
  setQuickToggle: (id: string, enabled: boolean) =>
    ipcRenderer.invoke("toggles:set", id, enabled),
  startScreenshot: () => ipcRenderer.send("screenshot:start"),
  openBuiltin: (id: string) => ipcRenderer.send("builtin:open", id),
  dragStart: (screenX: number, screenY: number) =>
    ipcRenderer.send("launcher:drag-start", screenX, screenY),
  dragMove: (screenX: number, screenY: number) =>
    ipcRenderer.send("launcher:drag-move", screenX, screenY),
  dragEnd: () => ipcRenderer.send("launcher:drag-end"),
  resize: (height: number, width?: number) =>
    ipcRenderer.send("launcher:resize", height, width),
  addPaths: (paths: string[]) => ipcRenderer.invoke("launcher:add-paths", paths),
  pinMatch: (id: string, pinned: boolean) =>
    ipcRenderer.invoke("launcher:pin-match", id, pinned),
  itemAction: (
    id: string,
    action:
      | "open"
      | "reveal"
      | "copy-path"
      | "copy-name"
      | "run-as-admin"
      | "preview"
      | "toggle-topmost"
      | "clipboard-copy"
      | "clipboard-delete"
      | "clipboard-clear",
  ) => ipcRenderer.invoke("launcher:item-action", id, action),
  clearClipboardHistory: () => ipcRenderer.invoke("clipboard:clear"),
  setBinding: (id: string, alias: string, hotkey: string) =>
    ipcRenderer.invoke("launcher:set-binding", id, alias, hotkey),
  onSetQuery: (callback: (text: string) => void) =>
    ipcRenderer.on("launcher:set-query", (_event, text) => callback(String(text ?? ""))),
  pathsForFiles: (files: File[]) => files.map((file) => webUtils.getPathForFile(file)),
  clipboardFiles: () => ipcRenderer.invoke("launcher:clipboard-files"),
  openPath: (filePath: string) => ipcRenderer.invoke("launcher:open-path", filePath),
  revealPath: (filePath: string) => ipcRenderer.invoke("launcher:reveal-path", filePath),
  onFocus: (callback: (point?: { x: number; y: number }) => void) =>
    ipcRenderer.on("launcher:focus", (_event, point) => callback(point)),
  onOpenSettings: (callback: (page?: string) => void) =>
    ipcRenderer.on("launcher:open-settings", (_event, page) => callback(page)),
  onIndexUpdated: (callback: () => void) =>
    ipcRenderer.on("launcher:index-updated", callback),
  onIconsUpdated: (callback: (updates: Record<string, string>) => void) =>
    ipcRenderer.on("launcher:icons-updated", (_event, updates) => {
      if (updates && typeof updates === "object") {
        callback(updates as Record<string, string>);
      }
    }),
  checkUpdate: () => ipcRenderer.invoke("updater:check"),
  downloadUpdate: (payload: unknown) => ipcRenderer.invoke("updater:download", payload),
  installUpdate: (installerPath?: string) =>
    ipcRenderer.invoke("updater:install", installerPath),
  openReleasePage: () => ipcRenderer.invoke("updater:open-release"),
  onUpdateProgress: (callback: (progress: { received: number; total: number }) => void) =>
    ipcRenderer.on("updater:progress", (_event, progress) => callback(progress)),
});
