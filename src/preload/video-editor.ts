import { contextBridge, ipcRenderer, webUtils } from "electron";

const MEDIA_SCHEME = "dockwisp-media";

contextBridge.exposeInMainWorld("videoEditor", {
  getInitialFile: (): Promise<string | null> => ipcRenderer.invoke("video-editor:get-initial-file"),
  onOpenFile: (callback: (filePath: string) => void) =>
    ipcRenderer.on("video-editor:open-file", (_event, filePath: string) => callback(filePath)),
  pickFile: (): Promise<string | null> => ipcRenderer.invoke("video-editor:pick-file"),
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),
  toMediaUrl: (filePath: string): string =>
    `${MEDIA_SCHEME}://local/${encodeURIComponent(String(filePath))}`,
  probe: (filePath: string) => ipcRenderer.invoke("video-editor:probe", filePath),
  getFfmpegStatus: () => ipcRenderer.invoke("video-editor:ffmpeg-status"),
  chooseFfmpeg: () => ipcRenderer.invoke("video-editor:choose-ffmpeg"),
  openFfmpegDownload: () => ipcRenderer.send("video-editor:open-ffmpeg-download"),
  exportVideo: (job: unknown) => ipcRenderer.invoke("video-editor:export", job),
  cancelExport: () => ipcRenderer.send("video-editor:cancel-export"),
  onProgress: (callback: (progress: { percent: number; timeSec: number }) => void) =>
    ipcRenderer.on("video-editor:progress", (_event, progress: { percent: number; timeSec: number }) =>
      callback(progress),
    ),
  showInFolder: (filePath: string) => ipcRenderer.send("video-editor:show-in-folder", filePath),
  openPath: (filePath: string) => ipcRenderer.send("video-editor:open-path", filePath),
  getTheme: (): Promise<"light" | "dark"> => ipcRenderer.invoke("video-editor:get-theme"),
  onTheme: (callback: (theme: "light" | "dark") => void) =>
    ipcRenderer.on("video-editor:theme", (_event, theme: "light" | "dark") => callback(theme)),
  close: () => ipcRenderer.send("video-editor:close"),
});
