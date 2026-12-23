import { contextBridge, ipcRenderer } from "electron";

/** Bridge for the eyedropper preview bubble: receive-only, no calls into main. */
contextBridge.exposeInMainWorld("eyedropper", {
  onFrame: (callback: (frame: Record<string, unknown>) => void) =>
    ipcRenderer.on("eyedropper:frame", (_event, frame: Record<string, unknown>) => callback(frame)),
  onCopied: (callback: (copied: Record<string, unknown>) => void) =>
    ipcRenderer.on("eyedropper:copied", (_event, copied: Record<string, unknown>) => callback(copied)),
  onLive: (callback: () => void) => ipcRenderer.on("eyedropper:live", () => callback()),
});
