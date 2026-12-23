import { readdir } from "node:fs/promises";
import path from "node:path";
import type { BrowserWindow } from "electron";
import { superPanelModel } from "../core/super-panel";
import { createToolWindow, UNKNOWN_METHOD } from "./tool-windows";

export interface ToolPageResult {
  page: string;
  errors: string[];
  /** Handler calls the smoke windows have no handler for; not failures. */
  missingHandlers: string[];
  /** Super panel only: rendered action rows. */
  items?: number;
}

const LOAD_TIMEOUT_MS = 6_000;
const SETTLE_MS = 600;
const MISSING_HANDLER = `Error invoking remote method 'tool:invoke': Error: ${UNKNOWN_METHOD}`;

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function loaded(window: BrowserWindow): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, LOAD_TIMEOUT_MS);
    const done = () => {
      clearTimeout(timer);
      resolve();
    };
    if (!window.webContents.isLoading()) done();
    else window.webContents.once("did-stop-loading", done);
  });
}

function stateFor(page: string): unknown {
  if (page !== "superpanel") return {};
  return {
    model: superPanelModel({ kind: "text", text: "Dockwisp smoke test" }),
    trigger: "hotkey",
  };
}

/**
 * Load every page under renderer/tools in a hidden, unfocusable window and
 * collect script errors, preload errors, failed loads and crashed renderers.
 * The windows get no handlers, so a page calling main on load sees "未知操作";
 * that is recorded apart from the errors.
 */
export async function smokeToolPages(): Promise<ToolPageResult[]> {
  const directory = path.join(__dirname, "..", "renderer", "tools");
  const pages = (await readdir(directory))
    .filter((file) => file.endsWith(".html"))
    .map((file) => file.slice(0, -".html".length))
    .sort();
  const opened = pages.map((page) => {
    const result: ToolPageResult = { page, errors: [], missingHandlers: [] };
    const window = createToolWindow(
      { page, title: page, width: 400, height: 300, minWidth: 200, minHeight: 120, skipTaskbar: true, handlers: {}, hidden: true },
      stateFor(page),
    );
    const contents = window.webContents;
    contents.on("console-message", (details) => {
      if (details.level !== "error") return;
      const at = `${path.basename(details.sourceId.split(/[?#]/, 1)[0])}:${details.lineNumber}`;
      const index = details.message.indexOf(MISSING_HANDLER);
      if (index >= 0) result.missingHandlers.push(details.message.slice(index + MISSING_HANDLER.length).trim());
      else result.errors.push(`${at} ${details.message}`);
    });
    contents.on("preload-error", (_event, preloadPath, error) => {
      result.errors.push(`preload ${path.basename(preloadPath)}: ${error.message}`);
    });
    contents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (isMainFrame && errorCode !== -3) result.errors.push(`load failed: ${errorCode} ${errorDescription}`);
    });
    contents.on("render-process-gone", (_event, details) => {
      result.errors.push(`renderer gone: ${details.reason} exitCode=${details.exitCode}`);
    });
    return { result, window };
  });
  try {
    await Promise.all(opened.map(({ window }) => loaded(window)));
    await wait(SETTLE_MS);
    for (const { result, window } of opened) {
      if (result.page !== "superpanel" || window.isDestroyed()) continue;
      result.items = await window.webContents
        .executeJavaScript("document.querySelectorAll('.sp-item').length", true)
        .catch(() => 0);
      if (!result.items) result.errors.push("super panel rendered no actions");
    }
  } finally {
    for (const { window } of opened) if (!window.isDestroyed()) window.destroy();
  }
  return opened.map(({ result }) => result);
}
