import { contextBridge, ipcRenderer } from "electron";

interface ScreenshotState {
  // Native captures: raw top-down RGBA pixels. Fallback: a JPEG data URL.
  pixels?: Uint8Array;
  imageUrl?: string;
  width: number;
  height: number;
  scaleFactor: number;
}

interface TranslationResult {
  translatedText: string;
  sourceLanguage: string;
  targetLanguage: string;
  provider: string;
}

interface OcrLayoutItem {
  text: string;
  box: { x: number; y: number; width: number; height: number };
}

interface OcrLayoutLine {
  text: string;
  box: { x: number; y: number; width: number; height: number };
  items?: OcrLayoutItem[];
}

interface OcrLayoutResult {
  text: string;
  lines: OcrLayoutLine[];
}

interface TranslateBatchResult {
  translations: string[];
  // True where the segment was left as is (already the target language, no
  // letters, or its translation failed).
  skipped: boolean[];
  sourceLanguage: string;
  targetLanguage: string;
  provider: string;
}

interface PinPayload {
  dataUrl: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LongRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface LongResult {
  pixels: Uint8Array;
  width: number;
  height: number;
}

interface RecordState {
  recording: boolean;
  active: boolean;
  paused: boolean;
  elapsedMs: number;
}

contextBridge.exposeInMainWorld("screenshot", {
  onState: (callback: (state: ScreenshotState) => void) =>
    ipcRenderer.on("screenshot:state", (_event, state: ScreenshotState) => callback(state)),
  onReset: (callback: () => void) =>
    ipcRenderer.on("screenshot:reset", () => callback()),
  ready: () => ipcRenderer.send("screenshot:ready"),
  // Main shows the window off-screen, then waits for a painted frame before
  // moving it on-screen (avoids a black first frame) and announces the reveal.
  onShown: (callback: () => void) => ipcRenderer.on("screenshot:shown", () => callback()),
  painted: () => ipcRenderer.send("screenshot:painted"),
  onRevealed: (callback: () => void) =>
    ipcRenderer.on("screenshot:revealed", () => callback()),
  close: () => ipcRenderer.send("screenshot:close"),
  pickResult: (result: unknown) => ipcRenderer.send("screenshot:pick-result", result),
  copyImage: (dataUrl: string): Promise<boolean> =>
    ipcRenderer.invoke("screenshot:copy-image", dataUrl),
  copyText: (text: string): Promise<boolean> =>
    ipcRenderer.invoke("screenshot:copy-text", text),
  saveImage: (dataUrl: string): Promise<string | null> =>
    ipcRenderer.invoke("screenshot:save-image", dataUrl),
  ocr: (dataUrl: string): Promise<string> => ipcRenderer.invoke("screenshot:ocr", dataUrl),
  ocrLayout: (dataUrl: string): Promise<OcrLayoutResult> =>
    ipcRenderer.invoke("screenshot:ocr-layout", dataUrl),
  translate: (text: string): Promise<TranslationResult> =>
    ipcRenderer.invoke("screenshot:translate", text),
  translateBatch: (texts: string[], target?: string): Promise<TranslateBatchResult> =>
    ipcRenderer.invoke("screenshot:translate-batch", texts, target),
  pin: (payload: PinPayload): Promise<boolean> =>
    ipcRenderer.invoke("screenshot:pin", payload),
  longStart: (rect: LongRect): void => ipcRenderer.send("screenshot:long-start", rect),
  onLongResult: (callback: (result: LongResult) => void) =>
    ipcRenderer.on("screenshot:long-result", (_event, result: LongResult) => callback(result)),
  onLongCancel: (callback: () => void) =>
    ipcRenderer.on("screenshot:long-cancel", () => callback()),
  recordStart: (payload: LongRect & { audio: "none" | "system" | "system+mic" }): void =>
    ipcRenderer.send("screenshot:record-start", payload),
  recordStop: (): void => ipcRenderer.send("screenshot:record-stop"),
  onRecordState: (callback: (state: RecordState) => void) =>
    ipcRenderer.on("screenshot:record-state", (_event, state: RecordState) => callback(state)),
});
