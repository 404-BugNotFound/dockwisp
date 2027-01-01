import {
  app,
  BrowserWindow,
  clipboard,
  dialog,
  globalShortcut,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  shell,
  Tray,
} from "electron";
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import {
  buildSearchForms,
  mergeMatches,
  rankFilePaths,
  scoreQuery,
  searchApps,
  searchCommands,
} from "../core/matcher";
import {
  convertCurrency,
  convertUnits,
  evaluateExpression,
  parseCurrencyPair,
} from "../core/calculator";
import { resolveTextTool } from "../core/text-tools";
import {
  AppEntry,
  AppMatch,
  BuiltinMatch,
  CommandMatch,
  CommandType,
  FileMatch,
  LoadedPlugin,
  PinnedMatch,
  SearchInput,
  SearchMatch,
} from "../core/types";
import { buildApplicationIndex, buildApplicationIndexAsync } from "./app-index";
import { watchAppIndexRoots } from "./app-index-watcher";
import { IconService } from "./icon-service";
import { englishTranslateScore, matchBuiltinFeatures } from "../core/builtin-features";
import { TranslateWindowController } from "./translate-window-controller";
import {
  isShellAppPath,
  isUwpAppId,
  resolveKnownFolderPath,
  shellAppTarget,
} from "../core/start-apps";
import {
  loadCachedStartApps,
  openShellApp,
  refreshStartApps,
  type ResolvedStartApp,
} from "./start-apps";
import {
  loadCachedInstalledApps,
  refreshInstalledApps,
  type InstalledApp,
} from "./installed-apps";
import { registerUpdater } from "./updater";
import { diagLog } from "./diag-log";
import { rendererSearchDiagnostic, SEARCH_VISIBLE_ROWS } from "../core/search-performance";
import { scoreSystemCommand, type SystemCommand } from "../core/system-commands";
import {
  initialLauncherGeometry,
  launcherAnimationFrame,
  launcherGeometryAfterRebuild,
  normalizeResizeRequest,
  planLauncherMove,
  planLauncherReset,
  planLauncherResize,
  planLauncherShow,
  type LauncherGeometry,
  type LauncherRect,
} from "../core/launcher-geometry";
import { HostsController } from "./hosts-controller";
import { DiffController } from "./diff-controller";
import { ToolsController } from "./tools-controller";
import { EyedropperController } from "./eyedropper-controller";
import { SuperPanelController, type SuperPanelTrigger } from "./super-panel-controller";
import { rightLongPressThreshold } from "../core/super-panel";
import { isProcessableImage } from "./file-actions";
import { pathExistsSoon } from "./path-probe";
import { broadcastToolTheme } from "./tool-windows";
import { smokeToolPages } from "./tool-pages-smoke";
import { isVideoFile, registerVideoMediaScheme, VideoEditorController } from "./video-editor-controller";
import { verifyFfmpeg } from "./ffmpeg";
import { ConvertController } from "./convert-controller";
import { LanTransferController } from "./lan-transfer-controller";
import { isConvertibleFile } from "../core/file-convert";
import {
  customItemKey,
  describeCustomItems,
  mergeCustomItems,
  type MergeCustomItemOptions,
  removeCustomItem,
} from "./custom-items";
import { CurrencyRates } from "./currency";
import { FILE_SEARCH_PAGE_SIZE, FileSearch, type FileSearchResult } from "./file-search";
import { ClipboardHistory } from "./clipboard-history";
import {
  killPortProcess,
  lookupAdapters,
  lookupPort,
  lookupPublicIp,
} from "./net-tools";
import { buildIpRows, describePortGroup, killConfirmStep, parseIpQuery, parsePortQuery, type KillTicket } from "../core/net-tools";
import { clipboardPreview, relativeTime } from "../core/clipboard-history";
import { plainTextCopyFeedback } from "../core/plain-text-paste";
import { expandPhrase, matchQuickPhrases } from "../core/quick-phrases";
import { DEFAULT_WEB_SHORTCUTS, matchWebShortcut } from "../core/web-shortcuts";
import {
  bindingConflict,
  matchAliases,
  upsertBinding,
  type ShortcutBinding,
} from "../core/shortcut-bindings";
import { appHotkeySlots, changedHotkeySlots, hotkeyConflictMessage } from "../core/hotkey-conflicts";
import {
  CLIPBOARD_CANDIDATE_WINDOW_MS,
  clipboardCandidates,
  type ClipboardCandidateType,
} from "../core/clipboard-candidates";
import { MouseHelper } from "./mouse-helper";
import { recognizeImageFile } from "./ocr";
import { PluginHost } from "./plugin-host";
import { PluginPackageInstaller } from "./plugin-package";
import { PluginRegistry } from "./plugin-registry";
import { PreviewController } from "./preview-controller";
import { listQuickToggles, setQuickToggle } from "./quick-toggles";
import { ScreenshotController } from "./screenshot-controller";
import { AppSettings, SettingsStore } from "./settings";
import { TranslationController } from "./translation-controller";
import { TRAY_ICON_DATA_URL } from "./tray-icon";
import { shouldRecordUsage, UsageStore } from "./usage-store";
import { rankSearchMatches } from "../core/search-ranking";
import {
  createLauncherWindow,
  cursorWorkArea,
  isOpaqueLauncher,
  LAUNCHER_WIDTH,
  launcherWorkAreas,
  SETTINGS_HEIGHT,
  SETTINGS_WIDTH,
  showLauncher,
} from "./windows";

app.setName("Dockwisp");
migrateLegacyUserData();
if (!app.requestSingleInstanceLock()) {
  app.quit();
}

/**
 * Migrate user data from the legacy directory to the current "Dockwisp"
 * user-data directory on first launch. Preserves settings, usage, currency
 * cache, plugins, pin list and Everything config/db for existing users.
 * Chromium/Electron caches are intentionally not copied. The legacy path is
 * kept for upgrades; removing it would lose existing user data.
 */
function migrateLegacyUserData(): void {
  const legacyDir = path.join(app.getPath("appData"), "OpenDock");
  const currentDir = app.getPath("userData");
  if (legacyDir === currentDir || !existsSync(legacyDir)) return;
  try {
    const entries = [
      "settings.json",
      "usage.json",
      "currency-rates.json",
      "plugins",
      "plugin-data",
      "plugin-files",
      "everything.ini",
      "everything.db",
    ];
    let copied = 0;
    mkdirSync(currentDir, { recursive: true });
    for (const name of entries) {
      const source = path.join(legacyDir, name);
      if (!existsSync(source)) continue;
      const target = path.join(currentDir, name);
      if (!existsSync(target)) {
        cpSync(source, target, { recursive: true });
        copied += 1;
      } else if (statSync(source).isDirectory() && statSync(target).isDirectory()) {
        copied += mergeMissingEntries(source, target);
      }
    }
    if (copied > 0) {
      console.log(`user data migrated from ${legacyDir} to ${currentDir} (${copied} entries)`);
    }
  } catch (error) {
    console.error(`user data migration failed (${legacyDir} -> ${currentDir})`, error);
  }
}

function mergeMissingEntries(sourceDir: string, targetDir: string): number {
  mkdirSync(targetDir, { recursive: true });
  let copied = 0;
  for (const entry of readdirSync(sourceDir, { withFileTypes: true })) {
    const source = path.join(sourceDir, entry.name);
    const target = path.join(targetDir, entry.name);
    if (entry.isDirectory()) {
      if (!existsSync(target)) {
        cpSync(source, target, { recursive: true });
        copied += 1;
      } else {
        copied += mergeMissingEntries(source, target);
      }
    } else if (!existsSync(target)) {
      copyFileSync(source, target);
      copied += 1;
    }
  }
  return copied;
}

let launcher: BrowserWindow | null = null;
let tray: Tray | null = null;
let quitting = false;
let registeredHotkey = "";
let registeredScreenshotHotkey = "";
let registeredTopmostHotkey = "";
let screenshot: ScreenshotController | null = null;
// Assigned once the settings store exists; lets module-level helpers read the
// live persisted launcher position without threading the store everywhere.
let getLauncherPosition: () => { x: number; y: number } | undefined = () => undefined;
// Bounds the main process last asked the launcher to take. Window geometry is
// always derived from these, never from getBounds(): on scaled displays the
// read-back size is rounded through physical pixels (720 can read as 723),
// and feeding it back moved the launcher a pixel on every resize.
let launcherGeometry: LauncherGeometry = initialLauncherGeometry(LAUNCHER_WIDTH);
// Frame most recently applied, which differs from launcherGeometry.layout while
// the hub open/close animation runs.
let launcherAppliedBounds: LauncherRect = { ...launcherGeometry.layout };
let launcherBoundsAnimation: NodeJS.Timeout | null = null;
// Forces the launcher into the foreground through the native input helper;
// assigned once the helper has started.
let activateLauncher: () => void | Promise<unknown> = () => undefined;
// Remembers the window the user was in before the launcher took focus, so a
// clipboard paste can go back there; assigned once the helper has started.
let captureForeground: () => void = () => undefined;
let openClipboardHistory: () => void = () => undefined;
// Reads the current selection and shows the super panel; assigned with the tool windows.
let openSuperPanel: (trigger: SuperPanelTrigger) => void = () => undefined;
let applyRightLongPress: (settings: AppSettings) => void = () => undefined;
let registeredSuperPanelHotkey = "";
// Opens the QR code tool with text to encode; assigned with the tool windows.
let openQrCode: (text: string) => void = () => undefined;
let registeredClipboardHotkey = "";
// Runs a result bound to a global hotkey; assigned with the IPC handlers.
let runBoundShortcut: (binding: ShortcutBinding) => void = () => undefined;
// Hotkeys of shortcutBindings that failed to register (taken by another app).
let failedBindingHotkeys: string[] = [];

/** Stop the hub open/close animation, if one is running. */
function stopLauncherAnimation(): void {
  if (launcherBoundsAnimation) clearInterval(launcherBoundsAnimation);
  launcherBoundsAnimation = null;
}

/** Apply bounds to the launcher; the size is always passed explicitly. */
function applyLauncherBounds(bounds: LauncherRect): void {
  if (!launcher || launcher.isDestroyed()) return;
  launcher.setBounds(bounds);
  launcherAppliedBounds = { ...bounds };
}

/** Show the launcher at its persisted position (or the default when unset). */
function summonLauncher(openSettings = false): void {
  if (launcher) {
    captureForeground();
    stopLauncherAnimation();
    launcherGeometry = planLauncherShow({
      state: launcherGeometry,
      saved: getLauncherPosition(),
      openSettings,
      settingsSize: { width: SETTINGS_WIDTH, height: SETTINGS_HEIGHT },
      compactWidth: LAUNCHER_WIDTH,
      workAreas: launcherWorkAreas(),
      cursorArea: cursorWorkArea(),
    });
    launcherAppliedBounds = { ...launcherGeometry.layout };
    showLauncher(launcher, openSettings, launcherGeometry.layout, activateLauncher);
  }
}

function normalizeInput(raw: unknown): SearchInput {
  if (!raw || typeof raw !== "object") return { type: "text", data: "" };
  const input = raw as { type?: unknown; data?: unknown };
  if (input.type === "files" && Array.isArray(input.data)) {
    const files = input.data
      .filter((item): item is string => typeof item === "string")
      .map((filePath) => {
        try {
          const stats = statSync(filePath);
          return {
            path: filePath,
            name: path.basename(filePath),
            isFile: stats.isFile(),
            isDirectory: stats.isDirectory(),
          };
        } catch {
          return null;
        }
      })
      .filter((item): item is NonNullable<typeof item> => item !== null);
    return { type: "files", data: files };
  }
  if (input.type === "img" && typeof input.data === "string") {
    return { type: "img", data: input.data };
  }
  return { type: "text", data: typeof input.data === "string" ? input.data : "" };
}

/**
 * Single-file fast path: read the legacy CF_FILENAMEW clipboard format directly.
 * Explorer writes it alongside CF_HDROP for a single copied file; it holds one
 * UTF-16LE path terminated by a NUL. Returns [] when absent or unreadable, so
 * the caller falls through to the PowerShell FileDropList path for multi-file
 * copies. We do NOT gate this on clipboard.availableFormats(), which does not
 * reliably report the format name for an Explorer copy.
 */
function readClipboardFileNameW(): string[] {
  try {
    const buffer = clipboard.readBuffer("FileNameW");
    if (!buffer || buffer.length === 0) return [];
    let text = buffer.toString("utf16le");
    const nul = text.indexOf("\u0000");
    if (nul >= 0) text = text.slice(0, nul);
    text = text.trim();
    if (!text || !existsSync(text)) return [];
    return [text];
  } catch {
    return [];
  }
}

/**
 * Multi-file path: ask PowerShell for the full FileDropList. Run without any
 * availableFormats() precheck (it misses Explorer's CF_HDROP). powershell.exe
 * 5.1 runs STA by default, which Get-Clipboard -Format FileDropList requires.
 */
function readClipboardFileDropList(): Promise<string[]> {
  return new Promise((resolve) => {
    const child = spawn(
      "powershell.exe",
      [
        "-NoProfile",
        "-NonInteractive",
        "-STA",
        "-Command",
        "[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-Clipboard -Format FileDropList | ForEach-Object { $_.FullName }",
      ],
      { windowsHide: true },
    );
    let output = "";
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk: string) => (output += chunk));
    const timer = setTimeout(() => child.kill(), 5_000);
    child.on("error", () => resolve([]));
    child.on("close", () => {
      clearTimeout(timer);
      resolve(
        output
          .split(/\r?\n/)
          .map((line) => line.trim())
          .filter((line) => line && existsSync(line)),
      );
    });
  });
}

const system32 = (name: string): string =>
  path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", name);

const SYSTEM_ICON_FALLBACK =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="3.2"/><path d="M19.4 15a1.7 1.7 0 0 0 .34 1.88l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06A1.7 1.7 0 0 0 15 19.4a1.7 1.7 0 0 0-1 .6 1.7 1.7 0 0 0-.4 1.1V21a2 2 0 1 1-4 0v-.1A1.7 1.7 0 0 0 8.6 19.4a1.7 1.7 0 0 0-1.88.34l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06A1.7 1.7 0 0 0 4.6 15a1.7 1.7 0 0 0-.6-1 1.7 1.7 0 0 0-1.1-.4H3a2 2 0 1 1 0-4h.1A1.7 1.7 0 0 0 4.6 8.6a1.7 1.7 0 0 0-.34-1.88l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06A1.7 1.7 0 0 0 9 4.6a1.7 1.7 0 0 0 1-.6 1.7 1.7 0 0 0 .4-1.1V3a2 2 0 1 1 4 0v.1A1.7 1.7 0 0 0 15 4.6a1.7 1.7 0 0 0 1.88-.34l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06A1.7 1.7 0 0 0 19.4 9c.12.38.33.72.6 1 .3.27.68.42 1.1.42H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5.58Z"/></svg>',
  );

const systemIconSvg = (body: string): string =>
  `data:image/svg+xml,${encodeURIComponent(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${body}</svg>`,
  )}`;

// Category fallbacks for commands that have no executable icon (mostly
// ms-settings URIs and Windows actions).
const SYSTEM_ICON_URLS: Record<string, string> = {
  lock: systemIconSvg('<rect x="5" y="10" width="14" height="10" rx="2"/><path d="M8 10V7a4 4 0 0 1 8 0v3"/>'),
  sleep: systemIconSvg('<path d="M20.5 14.5A8.5 8.5 0 1 1 9.5 3.5a7 7 0 0 0 11 11Z"/>'),
  recycle: systemIconSvg('<path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13M10 11v5M14 11v5"/>'),
  mute: systemIconSvg('<path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="M17 9l4 6M21 9l-4 6"/>'),
  "volume-up": systemIconSvg('<path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="M17 9a4 4 0 0 1 0 6M20 6a8 8 0 0 1 0 12"/>'),
  "volume-down": systemIconSvg('<path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="M17 9a4 4 0 0 1 0 6"/>'),
  shutdown: systemIconSvg('<path d="M12 3v9"/><path d="M7 6a8 8 0 1 0 10 0"/>'),
  restart: systemIconSvg('<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>'),
  settings: SYSTEM_ICON_FALLBACK,
  "display-settings": systemIconSvg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4"/>'),
  "sound-settings": systemIconSvg('<path d="M4 9v6h4l5 4V5L8 9H4Z"/><path d="M17 9a4 4 0 0 1 0 6"/>'),
  "network-settings": systemIconSvg('<circle cx="12" cy="12" r="8"/><path d="M4 12h16M12 4a12 12 0 0 1 0 16M12 4a12 12 0 0 0 0 16"/>'),
  "bluetooth-settings": systemIconSvg('<path d="M7 7l10 10-5 4V3l5 4L7 17"/>'),
  "apps-settings": systemIconSvg('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  "windows-update": systemIconSvg('<path d="M20 12a8 8 0 1 1-2.3-5.7"/><path d="M20 4v5h-5"/>'),
  personalization: systemIconSvg('<circle cx="12" cy="12" r="9"/><path d="M12 21a3 3 0 0 1 0-6c1.7 0 3-1.3 3-3"/>'),
  "privacy-settings": systemIconSvg('<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z"/>'),
  "datetime-settings": systemIconSvg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  "mouse-settings": systemIconSvg('<rect x="7" y="3" width="10" height="18" rx="5"/><path d="M12 3v7"/>'),
  "storage-settings": systemIconSvg('<rect x="3" y="5" width="18" height="6" rx="2"/><rect x="3" y="13" width="18" height="6" rx="2"/><path d="M7 8h.01M7 16h.01"/>'),
  "windows-security": systemIconSvg('<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z"/><path d="M9 12l2 2 4-4"/>'),
  firewall: systemIconSvg('<path d="M12 3l7 3v6c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6l7-3Z"/><path d="M9 9h6M9 13h6"/>'),
  printers: systemIconSvg('<path d="M7 8V3h10v5M7 17H5a2 2 0 0 1-2-2v-4a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v4a2 2 0 0 1-2 2h-2"/><rect x="7" y="14" width="10" height="7" rx="1"/>'),
  "default-apps": systemIconSvg('<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/>'),
  fonts: systemIconSvg('<path d="M6 4h12M12 4v16M8 20h8"/>'),
  "remote-desktop": systemIconSvg('<rect x="3" y="4" width="18" height="12" rx="2"/><path d="M8 20h8M12 16v4M8 10l-2 2 2 2M16 10l2 2-2 2"/>'),
  "system-info": systemIconSvg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  "system-properties": systemIconSvg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  dxdiag: systemIconSvg('<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9z"/>'),
  winver: systemIconSvg('<circle cx="12" cy="12" r="9"/><path d="M12 11v5M12 8h.01"/>'),
  "resource-monitor": systemIconSvg('<path d="M3 12h4l2-6 4 12 2-6h6"/>'),
  "performance-monitor": systemIconSvg('<path d="M3 12h4l2-6 4 12 2-6h6"/>'),
};

const systemIconCache = new Map<string, string>();

async function warmSystemIcons(): Promise<void> {
  if (!iconService) return;
  // One at a time: extraction runs in the background worker and the shell
  // fallback stays serial instead of firing dozens of lookups at startup.
  for (const command of SYSTEM_COMMANDS) {
    const source =
      command.iconSource ??
      (command.run && command.run.type !== "uri" ? command.run.target : undefined);
    if (!source || !path.isAbsolute(source)) continue;
    try {
      const url = await iconService.load(source);
      if (url) systemIconCache.set(command.id, url);
    } catch {
      // Optional Windows components may be missing; use the fallback icon.
    }
  }
}

const SYSTEM_COMMANDS: SystemCommand[] = [
  { id: "lock", title: "锁屏", subtitle: "锁定 Windows 会话", keywords: ["锁屏", "lock"] },
  { id: "sleep", title: "睡眠", subtitle: "让电脑进入睡眠", keywords: ["睡眠", "sleep"] },
  {
    id: "recycle",
    title: "清空回收站",
    subtitle: "永久删除回收站内容",
    keywords: ["清空回收站", "回收站", "recycle"],
  },
  { id: "mute", title: "静音", subtitle: "切换系统静音", keywords: ["静音", "mute"] },
  {
    id: "volume-up",
    title: "音量 +",
    subtitle: "提高系统音量",
    keywords: ["音量+", "音量加", "volup"],
  },
  {
    id: "volume-down",
    title: "音量 -",
    subtitle: "降低系统音量",
    keywords: ["音量-", "音量减", "voldown"],
  },
  { id: "shutdown", title: "关机", subtitle: "关闭电脑（需要确认）", keywords: ["关机", "shutdown"] },
  { id: "restart", title: "重启", subtitle: "重新启动电脑（需要确认）", keywords: ["重启", "restart"] },
  {
    id: "taskmgr",
    title: "任务管理器",
    subtitle: "打开任务管理器",
    keywords: ["任务管理器", "taskmgr"],
    iconSource: system32("Taskmgr.exe"),
  },
  {
    id: "settings",
    title: "系统设置",
    subtitle: "打开 Windows 设置",
    keywords: ["系统设置", "设置页", "ms-settings"],
  },
  {
    id: "explorer",
    title: "资源管理器",
    subtitle: "打开文件资源管理器",
    keywords: ["资源管理器", "explorer"],
    aliases: ["文件资源管理器", "File Explorer"],
    iconSource: system32("explorer.exe"),
  },
  {
    id: "control-panel",
    title: "控制面板",
    subtitle: "打开 Windows 控制面板",
    keywords: ["控制面板", "control panel", "control"],
    run: { type: "exe", target: system32("control.exe") },
  },
  {
    id: "regedit",
    title: "注册表编辑器",
    subtitle: "打开注册表编辑器",
    keywords: ["注册表", "注册表编辑器", "regedit"],
    // regedit.exe lives in %SystemRoot%, not System32; it requests elevation,
    // so it goes through ShellExecute (a plain spawn fails with EACCES).
    run: { type: "path", target: path.join(process.env.SystemRoot ?? "C:\\Windows", "regedit.exe") },
  },
  {
    id: "terminal",
    title: "终端（命令提示符）",
    subtitle: "打开命令提示符终端",
    keywords: ["终端", "命令提示符", "cmd", "terminal"],
    aliases: ["命令提示符", "Command Prompt"],
    run: { type: "path", target: system32("cmd.exe") },
  },
  {
    id: "powershell",
    title: "PowerShell",
    subtitle: "打开 Windows PowerShell",
    keywords: ["powershell", "ps", "命令行"],
    aliases: ["Windows PowerShell"],
    run: {
      type: "path",
      target: path.join(
        process.env.SystemRoot ?? "C:\\Windows",
        "System32",
        "WindowsPowerShell",
        "v1.0",
        "powershell.exe",
      ),
    },
  },
  {
    id: "windows-terminal",
    title: "Windows 终端",
    subtitle: "打开 Windows Terminal",
    keywords: ["windows terminal", "wt", "终端"],
    aliases: ["终端", "Terminal", "Windows Terminal"],
    run: { type: "exe", target: "wt.exe" },
  },
  {
    id: "device-manager",
    title: "设备管理器",
    subtitle: "查看和管理硬件设备",
    keywords: ["设备管理器", "设备管理", "devmgmt"],
    run: { type: "path", target: system32("devmgmt.msc") },
  },
  {
    id: "services",
    title: "服务",
    subtitle: "管理 Windows 服务",
    keywords: ["服务", "services", "services.msc"],
    run: { type: "path", target: system32("services.msc") },
  },
  {
    id: "disk-management",
    title: "磁盘管理",
    subtitle: "管理磁盘分区与卷",
    keywords: ["磁盘管理", "分区", "diskmgmt"],
    run: { type: "path", target: system32("diskmgmt.msc") },
  },
  {
    id: "event-viewer",
    title: "事件查看器",
    subtitle: "查看系统和应用事件日志",
    keywords: ["事件查看器", "事件日志", "eventvwr"],
    run: { type: "path", target: system32("eventvwr.msc") },
  },
  {
    id: "task-scheduler",
    title: "任务计划程序",
    subtitle: "管理计划任务",
    keywords: ["任务计划", "任务计划程序", "taskschd"],
    run: { type: "path", target: system32("taskschd.msc") },
  },
  {
    id: "programs-features",
    title: "程序和功能",
    subtitle: "卸载或更改已安装的程序",
    keywords: ["程序和功能", "卸载程序", "appwiz"],
    run: { type: "exe", target: system32("control.exe"), args: ["appwiz.cpl"] },
  },
  {
    id: "power-options",
    title: "电源选项",
    subtitle: "配置电源计划与睡眠行为",
    keywords: ["电源选项", "电源计划", "powercfg"],
    run: { type: "exe", target: system32("control.exe"), args: ["powercfg.cpl"] },
  },
  {
    id: "network-connections",
    title: "网络连接",
    subtitle: "查看和配置网络适配器",
    keywords: ["网络连接", "网卡", "ncpa"],
    run: { type: "exe", target: system32("control.exe"), args: ["ncpa.cpl"] },
  },
  {
    id: "system-info",
    title: "系统信息",
    subtitle: "查看计算机硬件与系统信息",
    keywords: ["系统信息", "硬件信息", "msinfo"],
    run: { type: "exe", target: system32("msinfo32.exe") },
  },
  {
    id: "resource-monitor",
    title: "资源监视器",
    subtitle: "实时查看 CPU、内存、磁盘和网络",
    keywords: ["资源监视器", "性能监控", "resmon"],
    run: { type: "exe", target: system32("resmon.exe") },
  },
  {
    id: "performance-monitor",
    title: "性能监视器",
    subtitle: "打开 Windows 性能监视器",
    keywords: ["性能监视器", "perfmon"],
    // perfmon.exe requests highestAvailable; CreateProcess cannot elevate.
    run: { type: "path", target: system32("perfmon.exe") },
  },
  {
    id: "computer-management",
    title: "计算机管理",
    subtitle: "集中管理设备、磁盘和服务",
    keywords: ["计算机管理", "compmgmt"],
    run: { type: "path", target: system32("compmgmt.msc") },
  },
  {
    id: "group-policy",
    title: "本地组策略编辑器",
    subtitle: "打开本地组策略编辑器",
    keywords: ["组策略", "组策略编辑器", "gpedit"],
    run: { type: "path", target: system32("gpedit.msc") },
  },
  {
    id: "system-config",
    title: "系统配置",
    subtitle: "启动项与系统诊断配置",
    keywords: ["系统配置", "启动项", "msconfig"],
    // msconfig.exe requires administrator; launch via ShellExecute for UAC.
    run: { type: "path", target: system32("msconfig.exe") },
  },
  {
    id: "system-properties",
    title: "系统属性",
    subtitle: "查看计算机名、硬件和高级设置",
    keywords: ["系统属性", "计算机名", "sysdm"],
    run: { type: "exe", target: system32("control.exe"), args: ["sysdm.cpl"] },
  },
  {
    id: "windows-security",
    title: "Windows 安全中心",
    subtitle: "病毒防护与设备安全性",
    keywords: ["安全中心", "windows defender", "defender", "杀毒"],
    run: { type: "uri", target: "ms-settings:windowsdefender" },
  },
  {
    id: "firewall",
    title: "防火墙",
    subtitle: "Windows Defender 防火墙设置",
    keywords: ["防火墙", "firewall"],
    run: { type: "exe", target: system32("control.exe"), args: ["firewall.cpl"] },
  },
  {
    id: "printers",
    title: "打印机和扫描仪",
    subtitle: "管理打印机与扫描设备",
    keywords: ["打印机", "扫描仪", "printers"],
    run: { type: "uri", target: "ms-settings:printers" },
  },
  {
    id: "default-apps",
    title: "默认应用",
    subtitle: "配置文件类型和协议的默认程序",
    keywords: ["默认应用", "默认程序", "default apps"],
    run: { type: "uri", target: "ms-settings:defaultapps" },
  },
  {
    id: "fonts",
    title: "字体",
    subtitle: "查看和安装系统字体",
    keywords: ["字体", "fonts"],
    run: { type: "uri", target: "ms-settings:fonts" },
  },
  {
    id: "remote-desktop",
    title: "远程桌面",
    subtitle: "远程桌面连接与设置",
    keywords: ["远程桌面", "远程连接", "remote desktop", "mstsc"],
    run: { type: "uri", target: "ms-settings:remotedesktop" },
  },
  {
    id: "dxdiag",
    title: "DirectX 诊断工具",
    subtitle: "查看显卡和音频设备信息",
    keywords: ["directx", "dxdiag", "显卡信息"],
    run: { type: "exe", target: system32("dxdiag.exe") },
  },
  {
    id: "winver",
    title: "Windows 版本",
    subtitle: "查看 Windows 版本信息",
    keywords: ["windows 版本", "系统版本", "winver"],
    run: { type: "exe", target: system32("winver.exe") },
  },
  {
    id: "display-settings",
    title: "显示设置",
    subtitle: "分辨率、缩放与多显示器",
    keywords: ["显示设置", "分辨率", "缩放", "display"],
    run: { type: "uri", target: "ms-settings:display" },
  },
  {
    id: "sound-settings",
    title: "声音设置",
    subtitle: "输出设备与音量设置",
    keywords: ["声音设置", "音频设置", "sound"],
    run: { type: "uri", target: "ms-settings:sound" },
  },
  {
    id: "network-settings",
    title: "网络设置",
    subtitle: "Wi-Fi、以太网与代理设置",
    keywords: ["网络设置", "wifi", "以太网", "network"],
    run: { type: "uri", target: "ms-settings:network" },
  },
  {
    id: "bluetooth-settings",
    title: "蓝牙设置",
    subtitle: "管理蓝牙设备",
    keywords: ["蓝牙", "bluetooth"],
    run: { type: "uri", target: "ms-settings:bluetooth" },
  },
  {
    id: "apps-settings",
    title: "应用和功能",
    subtitle: "管理已安装的应用",
    keywords: ["应用和功能", "应用管理", "apps"],
    run: { type: "uri", target: "ms-settings:appsfeatures" },
  },
  {
    id: "windows-update",
    title: "Windows 更新",
    subtitle: "检查并安装系统更新",
    keywords: ["windows 更新", "系统更新", "update"],
    run: { type: "uri", target: "ms-settings:windowsupdate" },
  },
  {
    id: "personalization",
    title: "个性化",
    subtitle: "主题、壁纸与颜色",
    keywords: ["个性化", "壁纸", "主题", "personalization"],
    run: { type: "uri", target: "ms-settings:personalization" },
  },
  {
    id: "privacy-settings",
    title: "隐私设置",
    subtitle: "应用权限与隐私选项",
    keywords: ["隐私", "权限", "privacy"],
    run: { type: "uri", target: "ms-settings:privacy" },
  },
  {
    id: "datetime-settings",
    title: "日期和时间",
    subtitle: "时间、时区与日期格式",
    keywords: ["日期和时间", "时间设置", "时区", "datetime"],
    run: { type: "uri", target: "ms-settings:dateandtime" },
  },
  {
    id: "mouse-settings",
    title: "鼠标设置",
    subtitle: "指针、滚轮与鼠标按键",
    keywords: ["鼠标设置", "鼠标", "mouse"],
    run: { type: "uri", target: "ms-settings:mousetouchpad" },
  },
  {
    id: "storage-settings",
    title: "存储设置",
    subtitle: "磁盘空间与存储感知",
    keywords: ["存储设置", "磁盘空间", "storage"],
    run: { type: "uri", target: "ms-settings:storagesense" },
  },
];

function systemMatch(command: SystemCommand, score: number): BuiltinMatch {
  return {
    id: `system:${command.id}`,
    kind: "builtin" as const,
    action: "system" as const,
    title: command.title,
    subtitle: command.subtitle,
    score,
    payload: command.id,
    iconUrl:
      systemIconCache.get(command.id) ??
      SYSTEM_ICON_URLS[command.id] ??
      SYSTEM_ICON_FALLBACK,
  };
}

/** The system command a Start Menu app name is an alias of, if any. */
function systemCommandForAlias(name: string): SystemCommand | undefined {
  const lower = name.trim().toLowerCase();
  return SYSTEM_COMMANDS.find((command) =>
    command.aliases?.some((alias) => alias.toLowerCase() === lower),
  );
}

function systemMatches(query: string, lower: string): BuiltinMatch[] {
  return SYSTEM_COMMANDS.map((command) => ({ command, score: scoreSystemCommand(command, query, lower) }))
    .filter(({ score }) => score >= 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, 3)
    .map(({ command, score }) => systemMatch(command, score));
}

function builtinMatches(input: SearchInput): BuiltinMatch[] {
  // File inputs are handled separately (convert targets) in the search handler.
  if (input.type !== "text") return [];
  const query = input.data.trim();
  if (!query) return [];
  const lower = query.toLowerCase();
  const matches: BuiltinMatch[] = [];
  // Table-driven fuzzy matching (prefix / pinyin / initials) for every built-in
  // feature, so "文" surfaces both 文件转换 and 文本对比, "wjzh"/"wbdb" and the
  // initials all hit, instead of the old hand-written includes/startsWith list.
  for (const { id, score } of matchBuiltinFeatures(query)) {
    const meta = BUILTIN_FEATURE_META[id];
    if (!meta) continue;
    matches.push({
      id,
      kind: "builtin",
      action: meta.action,
      title: meta.title,
      subtitle: meta.subtitle,
      score,
      ...(meta.payload !== undefined ? { payload: meta.payload } : {}),
      ...(meta.iconUrl ? { iconUrl: meta.iconUrl } : {}),
    });
  }
  // "翻译 xxx" / "translate xxx" keeps its parameterised special handling.
  const explicit = query.match(/^(?:翻译|translate)\s+(.+)$/i);
  // English text: offer to open the editable translation window with it.
  const englishScore = explicit ? -1 : englishTranslateScore(query);
  if (englishScore >= 0) {
    matches.push({
      id: "builtin:translate-text",
      kind: "builtin",
      action: "translate-window",
      title: "翻译",
      subtitle: `翻译 “${query.length > 40 ? `${query.slice(0, 40)}…` : query}”`,
      score: englishScore,
      payload: query,
      iconUrl: TRANSLATE_ICON_URL,
    });
  }
  if (explicit) {
    const payload = explicit[1];
    matches.push({
      id: "builtin:translate",
      kind: "builtin",
      action: "translate",
      title: `翻译：${payload}`,
      subtitle: "使用已配置的翻译提供器",
      score: 1_100,
      payload,
    });
  }
  matches.push(...systemMatches(query, lower));
  // Offer a full-disk file search for any normal text query; choosing it flips
  // the input into file-search mode (handled by the renderer).
  matches.push({
    id: "builtin:file-search",
    kind: "builtin",
    action: "file-search",
    title: `搜索文件 “${query}”`,
    subtitle: "Everything 全盘文件搜索",
    score: 100,
    payload: query,
    iconUrl: FILE_SEARCH_ICON_URL,
  });
  return matches;
}

/**
 * Produce at most one primary "tool" result (calculator / unit / currency /
 * text tool) for a text query. These outrank apps for valid expressions. The
 * currency network call only happens when a currency pair is detected.
 */
async function toolMatches(
  input: SearchInput,
  currency: CurrencyRates,
): Promise<BuiltinMatch[]> {
  if (input.type !== "text") return [];
  const query = input.data.trim();
  if (!query) return [];

  // 1) Currency (needs rates; detect the pair before any network call).
  const pair = parseCurrencyPair(query);
  if (pair) {
    const rates = await currency.ensureRates();
    if (rates) {
      const converted = convertCurrency(pair.amount, pair.from, pair.to, rates);
      if (converted !== null) {
        const display = `${formatMoney(converted)} ${pair.to}`;
        const date = currency.date ? ` · ${currency.date}` : "";
        return [
          {
            id: "tool:currency",
            kind: "builtin",
            action: "copy",
            title: display,
            subtitle: `汇率 · ${pair.amount} ${pair.from} → ${pair.to}${date}`,
            score: 1_800,
            payload: display,
          },
        ];
      }
    }
    // Rates unavailable: do not emit a currency result.
    return [];
  }

  // 2) Unit conversion.
  const unit = convertUnits(query);
  if (unit) {
    return [
      {
        id: "tool:unit",
        kind: "builtin",
        action: "copy",
        title: unit.display,
        subtitle: `单位换算 · ${query}`,
        score: 1_750,
        payload: unit.display,
      },
    ];
  }

  // 3) Text tools (JSON / Base64 / timestamp / hash / regex). Check before
  // arithmetic so a date like 2026-10-19 is not parsed as subtraction.
  const tool = resolveTextTool(query);
  if (tool) {
    return [
      {
        id: "tool:text",
        kind: "builtin",
        action: tool.action,
        title: tool.title,
        subtitle: tool.subtitle,
        score: tool.score,
        payload: tool.payload,
      },
    ];
  }

  // 4) Arithmetic (only when an operator/function/paren is present).
  const math = evaluateExpression(query);
  if (math) {
    return [
      {
        id: "tool:math",
        kind: "builtin",
        action: "copy",
        title: math.display,
        subtitle: `计算 · ${query}`,
        score: 1_900,
        payload: math.display,
      },
    ];
  }

  return [];
}

/** Money formatting: two decimals, thousands separators. */
function formatMoney(value: number): string {
  return value.toLocaleString("en-US", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });
}

function sha1(value: string): string {
  return createHash("sha1").update(value).digest("hex");
}

/** Background icon extraction/caching; created once the app is ready. */
let iconService: IconService | null = null;

async function shellIconDataUrl(source: string): Promise<string | undefined> {
  const image = await app.getFileIcon(source, { size: "large" });
  return image.isEmpty() ? undefined : image.toDataURL();
}

/** launcher:search stages slower than this are written to logs/search.log. */
const SLOW_SEARCH_LOG_MS = 150;
/** Delay before the startup Get-StartApps run, so first searches are not contended. */
const START_APPS_STARTUP_DELAY_MS = 15_000;
/** Delay before the lighter uninstall-registry scan (apps without shortcuts). */
const INSTALLED_APPS_STARTUP_DELAY_MS = 5_000;
/** Minimum gap between Start Apps re-enumerations triggered by Start Menu changes. */
const START_APPS_MIN_INTERVAL_MS = 60_000;
/** Main-thread stall probe: tick interval and the stall length worth logging. */
const MAIN_STALL_PROBE_MS = 250;
const MAIN_STALL_LOG_MS = 200;
const SCREENSHOT_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8V5a1 1 0 0 1 1-1h3M16 4h3a1 1 0 0 1 1 1v3M20 16v3a1 1 0 0 1-1 1h-3M8 20H5a1 1 0 0 1-1-1v-3"/></svg>',
  );

const RECORD_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2.5"/><circle cx="12" cy="12" r="3" fill="#8a8f9f"/></svg>',
  );

const PLUGIN_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M10 3h4v3a2 2 0 1 0 4 0h3v6h-2.5a2.5 2.5 0 1 0 0 5H21v4h-5v-2a2 2 0 1 0-4 0v2H3v-4h2a2.5 2.5 0 1 0 0-5H3V9h3a2 2 0 1 0 4 0V6h0Z"/></svg>',
  );

const FILE_SEARCH_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="M16.4 16.4 21 21"/></svg>',
  );

const HOSTS_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/></svg>',
  );

const DIFF_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4" width="7.5" height="16" rx="1.5"/><rect x="13.5" y="4" width="7.5" height="16" rx="1.5"/><path d="M5.5 9h2.5M5.5 13h2.5M16 9h2.5M16 13h2.5"/></svg>',
  );

const TRANSLATE_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 5h8M8 3v2M6 5c0 4 2.5 7 6 8M10 5c-.5 3.5-3 6.5-6 8"/><path d="m13 21 4-9 4 9M14.5 18h5"/></svg>',
  );

const CONVERT_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 8h13l-3.5-3.5M20 16H7l3.5 3.5"/></svg>',
  );

const LAN_TRANSFER_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="5" width="11" height="8" rx="1.2"/><path d="M5.5 16h5"/><rect x="16" y="7" width="5.5" height="11" rx="1.2"/><path d="M18 15.5h1.5"/></svg>',
  );

const VIDEO_EDITOR_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="5" width="18" height="14" rx="2"/><path d="M3 9h18M7 5v4M12 5v4M17 5v4"/><path d="m10.5 12 4 2.5-4 2.5z"/></svg>',
  );

const CLIPBOARD_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="5" y="4" width="14" height="17" rx="2"/><path d="M9 4V3h6v1M9 10h6M9 14h6M9 18h3"/></svg>',
  );

const PHRASE_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M4 6h16M4 11h10M4 16h7"/><path d="m15 19 5-5-2-2-5 5v2Z"/></svg>',
  );

const WEB_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/></svg>',
  );

const FILES_ICON_URL =
  "data:image/svg+xml," +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/></svg>',
  );

function toolIconUrl(paths: string): string {
  return (
    "data:image/svg+xml," +
    encodeURIComponent(
      `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" fill="none" stroke="#8a8f9f" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${paths}</svg>`,
    )
  );
}

const PORT_ICON_URL = toolIconUrl(
  '<circle cx="7" cy="7" r="2"/><circle cx="17" cy="7" r="2"/><path d="M7 9v5a5 5 0 0 0 5 5h0M17 9v5"/><path d="M4 21h6"/>',
);

const IP_ICON_URL = toolIconUrl(
  '<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z"/>',
);


type ToolId = "color-picker" | "ruler" | "qrcode" | "regex" | "json" | "notes" | "env" | "rename" | "hash" | "image-compress";

/** The tool windows (ToolsController), listed in search and the Dockwisp center. */
const TOOL_ENTRIES: Array<{ id: ToolId; title: string; subtitle: string; icon: string }> = [
  {
    id: "color-picker",
    title: "取色器",
    subtitle: "屏幕取色，复制 HEX / RGB / HSL",
    icon: '<path d="m14.5 5.5 4 4M4 20l1-4 9.5-9.5a2.1 2.1 0 0 1 3 3L8 19Z"/><path d="m16 3 5 5"/>',
  },
  {
    id: "ruler",
    title: "屏幕尺子",
    subtitle: "置顶的半透明尺子，量取屏幕像素",
    icon: '<rect x="2.5" y="8" width="19" height="8" rx="1.5"/><path d="M6.5 8v3M10.5 8v4M14.5 8v3M18.5 8v4"/>',
  },
  {
    id: "qrcode",
    title: "二维码",
    subtitle: "文字生成二维码 · 框选屏幕或图片识别",
    icon: '<rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><path d="M14 14h3v3M21 14v.01M17 21h4v-4M14 18v3"/>',
  },
  {
    id: "regex",
    title: "正则测试",
    subtitle: "实时高亮匹配、分组与替换结果",
    icon: '<path d="M17 3v8M13.5 5l7 4M13.5 9l7-4"/><rect x="3" y="15" width="6" height="6" rx="1"/>',
  },
  {
    id: "json",
    title: "JSON 格式化",
    subtitle: "格式化 / 压缩 / 键排序，定位错误行列",
    icon: '<path d="M8 3H7a2 2 0 0 0-2 2v4a2 2 0 0 1-2 2 2 2 0 0 1 2 2v4a2 2 0 0 0 2 2h1M16 3h1a2 2 0 0 1 2 2v4a2 2 0 0 0 2 2 2 2 0 0 0-2 2v4a2 2 0 0 1-2 2h-1"/>',
  },
  {
    id: "notes",
    title: "便签",
    subtitle: "桌面便签与待办，可置顶",
    icon: '<path d="M5 3h14a2 2 0 0 1 2 2v10l-6 6H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2Z"/><path d="M15 21v-6h6M7 8h10M7 12h6"/>',
  },
  {
    id: "env",
    title: "环境变量",
    subtitle: "编辑用户 / 系统环境变量，PATH 按条目编辑",
    icon: '<rect x="3" y="4" width="18" height="16" rx="2"/><path d="m7 9 3 3-3 3M12 15h5"/>',
  },
  {
    id: "rename",
    title: "批量重命名",
    subtitle: "拖入文件，按规则预览后批量改名",
    icon: '<path d="M4 7V5h11v2M9.5 5v14M7 19h5"/><path d="m15 17 4-4 2 2-4 4h-2Z"/>',
  },
  {
    id: "hash",
    title: "文件哈希校验",
    subtitle: "计算 MD5 / SHA1 / SHA256，粘贴校验值自动比对",
    icon: '<path d="M10 3 8 21M16 3l-2 18M4 8.5h16M3.5 15.5h16"/>',
  },
  {
    id: "image-compress",
    title: "图片压缩 / 缩放",
    subtitle: "批量压缩 JPG / PNG / WebP / AVIF，按比例或尺寸缩放",
    icon: '<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>',
  },
];

/** A JSON array of paths from a match payload; [] for anything else. */
function parseFileList(payload: string): string[] {
  if (!payload.startsWith("[")) return [];
  try {
    const parsed = JSON.parse(payload) as unknown;
    return Array.isArray(parsed) ? parsed.filter((item): item is string => typeof item === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Presentation + action metadata for each built-in feature id, keyed to the
 * ids in src/core/builtin-features.ts. `builtinMatches` looks a feature up here
 * after `matchBuiltinFeatures` scores the query. Defined after the icon URL
 * constants so it can reference them at module-init time.
 */
interface BuiltinFeatureMeta {
  action: BuiltinMatch["action"];
  title: string;
  subtitle: string;
  payload?: string;
  iconUrl?: string;
}

const BUILTIN_FEATURE_META: Record<string, BuiltinFeatureMeta> = {
  "builtin:settings": {
    action: "settings",
    title: "设置",
    subtitle: "快捷键、外观与翻译服务",
    iconUrl: SYSTEM_ICON_URLS.settings,
  },
  "builtin:plugins": {
    action: "plugins",
    title: "插件",
    subtitle: "管理已安装插件与内置工具",
    iconUrl: PLUGIN_ICON_URL,
  },
  "builtin:screenshot": {
    action: "screenshot",
    title: "截图",
    subtitle: "区域截图 · 编辑 · OCR · 翻译",
    iconUrl: SCREENSHOT_ICON_URL,
  },
  "builtin:record": {
    action: "record",
    title: "录屏",
    subtitle: "全屏或区域录屏 · 可录系统声音与麦克风",
    iconUrl: RECORD_ICON_URL,
  },
  "builtin:hosts": {
    action: "hosts",
    title: "hosts 切换",
    subtitle: "管理并切换多套 hosts 方案",
    iconUrl: HOSTS_ICON_URL,
  },
  "builtin:diff": {
    action: "diff",
    title: "文本对比",
    subtitle: "左右对比两段文本并高亮差异",
    iconUrl: DIFF_ICON_URL,
  },
  "builtin:convert": {
    action: "convert",
    title: "文件转换",
    subtitle: "图片、数据、PDF、Office 与音视频格式互转",
    iconUrl: CONVERT_ICON_URL,
  },
  "builtin:window-search": {
    action: "window-search",
    title: "切换窗口",
    subtitle: "输入“窗口 关键词”筛选窗口",
    payload: "",
  },
  "builtin:topmost": {
    action: "topmost-search",
    title: "窗口置顶",
    subtitle: "输入“置顶 关键词”选择要置顶的窗口",
    payload: "",
  },
  "builtin:clipboard": {
    action: "clipboard-history",
    title: "剪贴板历史",
    subtitle: "输入“剪贴板 关键词”搜索复制过的文本、文件和图片",
    payload: "",
    iconUrl: CLIPBOARD_ICON_URL,
  },
  "builtin:port": {
    action: "port-search",
    title: "端口占用查询",
    subtitle: "输入“端口 8080”查看占用该端口的进程",
    payload: "",
    iconUrl: PORT_ICON_URL,
  },
  "builtin:ip": {
    action: "ip-search",
    title: "本机 IP 信息",
    subtitle: "内网 IPv4 / IPv6、网卡与 MAC，回车复制",
    payload: "",
    iconUrl: IP_ICON_URL,
  },
  "builtin:translate-window": {
    action: "translate-window",
    title: "翻译",
    subtitle: "打开翻译窗口，编辑并翻译文本",
    payload: "",
    iconUrl: TRANSLATE_ICON_URL,
  },
  "builtin:lan-transfer": {
    action: "lan-transfer",
    title: "局域网互传",
    subtitle: "扫码在手机与电脑之间互传文件",
    payload: "",
    iconUrl: LAN_TRANSFER_ICON_URL,
  },
  "builtin:video-editor": {
    action: "video-editor",
    title: "视频工具箱",
    subtitle: "剪切 · 裁剪 · 打码 · 调速 · 导出 MP4 / GIF / MP3",
    payload: "",
    iconUrl: VIDEO_EDITOR_ICON_URL,
  },
  ...Object.fromEntries(
    TOOL_ENTRIES.map((tool) => [
      `builtin:${tool.id}`,
      { action: "tool" as const, title: tool.title, subtitle: tool.subtitle, payload: tool.id, iconUrl: toolIconUrl(tool.icon) },
    ]),
  ),
};

function pluginIconUrl(plugin: LoadedPlugin): string | undefined {
  const logo = plugin.manifest.logo;
  if (!logo) return undefined;
  const filePath = path.resolve(plugin.directory, logo);
  if (!existsSync(filePath)) return undefined;
  try {
    const image = nativeImage.createFromPath(filePath);
    return image.isEmpty() ? undefined : image.toDataURL();
  } catch {
    return undefined;
  }
}

function pluginDescription(plugin: LoadedPlugin): string {
  const descriptions = plugin.manifest.features
    .map((feature) => feature.description || feature.explain)
    .filter((value): value is string => typeof value === "string" && value.trim() !== "");
  if (descriptions.length === 0) return `${plugin.manifest.features.length} 个可用功能`;
  return [...new Set(descriptions)].slice(0, 2).join(" · ");
}

const pendingIconUpdates = new Map<string, Promise<void>>();

function sendIconUpdate(matchId: string, iconUrl: string): void {
  if (!launcher || launcher.isDestroyed()) return;
  const contents = launcher.webContents;
  if (contents.isDestroyed()) return;
  contents.send("launcher:icons-updated", { [matchId]: iconUrl });
}

function peekAppIcon(match: AppMatch): string | undefined {
  if (!iconService) return undefined;
  if (match.iconPath) {
    const cached = iconService.peek(match.iconPath);
    if (cached) return cached;
  }
  return iconService.peek(match.path);
}

async function resolveAppIcon(match: AppMatch): Promise<string | undefined> {
  if (!iconService) return undefined;
  if (match.iconPath) {
    const url = await iconService.load(match.iconPath);
    if (url) return url;
  }
  return iconService.load(match.path);
}

function requestIconUpdate(match: AppMatch): void {
  if (!iconService || pendingIconUpdates.has(match.id)) return;
  // Defer past the search IPC reply: resolving a shortcut and starting the
  // worker do synchronous work before their first await.
  const task = new Promise<void>((resolve) => {
    setImmediate(() => {
      resolveAppIcon(match)
        .then((iconUrl) => {
          if (iconUrl) sendIconUpdate(match.id, iconUrl);
        })
        .catch(() => undefined)
        .finally(resolve);
    });
  }).finally(() => {
    pendingIconUpdates.delete(match.id);
  });
  pendingIconUpdates.set(match.id, task);
}

/**
 * Serialise one match for the renderer. Plugin icons use a file URL; app icons
 * come from the in-memory icon memo, and uncached ones are resolved in the
 * background rather than awaited here.
 */
function serializeMatch(match: SearchMatch, withIcon: boolean): SearchMatch {
  if (match.kind === "plugin") {
    if (match.iconPath && existsSync(match.iconPath)) {
      return { ...match, iconUrl: pathToFileURL(match.iconPath).toString() };
    }
    return match;
  }
  if (match.kind === "app" && withIcon && !match.iconUrl) {
    const iconUrl = peekAppIcon(match);
    if (iconUrl) return { ...match, iconUrl };
    requestIconUpdate(match);
  }
  return match;
}

/**
 * Serialise a result set, attaching cached icons only to the initially visible
 * rows. Unresolved icons are requested off the search path and pushed to the
 * renderer later via "launcher:icons-updated", so PE/shortcut extraction, PNG
 * encoding or a stalled shell lookup can never delay the search IPC reply.
 */
async function serializeMatches(matches: SearchMatch[]): Promise<SearchMatch[]> {
  return matches.map((match, index) => {
    // App icons are the user-facing requirement; extracting icons for arbitrary
    // files is slow (dozens of shell icon lookups per query) and not worth it.
    const wantsIcon = match.kind === "app" && index < SEARCH_VISIBLE_ROWS;
    return serializeMatch(match, wantsIcon);
  });
}

/** Strip the volatile fields from a match to store a clean pinned snapshot. */
function toPinnedSnapshot(match: SearchMatch): PinnedMatch {
  const snapshot: PinnedMatch = {
    id: match.id,
    kind: match.kind,
    title: match.title,
    subtitle: match.subtitle,
  };
  if (match.kind === "app" || match.kind === "file") {
    snapshot.path = match.path;
  } else if (match.kind === "plugin") {
    snapshot.pluginId = match.pluginId;
    snapshot.featureCode = match.featureCode;
    snapshot.commandType = match.commandType;
    snapshot.payload = match.payload;
    snapshot.iconPath = match.iconPath;
    snapshot.mainHide = match.mainHide;
  } else if (match.kind === "builtin") {
    snapshot.action = match.action;
    if (match.payload !== undefined) snapshot.payload = match.payload;
  }
  return snapshot;
}

/** Collect launchable paths from pinned snapshots so the index can include them. */
function pinnedAppPaths(pinned: PinnedMatch[]): string[] {
  return pinned
    .filter((item) => (item.kind === "app" || item.kind === "file") && item.path)
    .map((item) => item.path as string);
}

/** Rebuild a live SearchMatch from a stored pinned snapshot (score by order). */
function pinnedToMatch(snapshot: PinnedMatch, index: number): SearchMatch | null {
  const score = 1_000 - index;
  if (snapshot.kind === "app") {
    if (!snapshot.path || (!isShellAppPath(snapshot.path) && !existsSync(snapshot.path))) return null;
    return {
      id: snapshot.id,
      kind: "app",
      title: snapshot.title,
      subtitle: snapshot.subtitle,
      score,
      path: snapshot.path,
      pinned: true,
    } satisfies AppMatch;
  }
  if (snapshot.kind === "file") {
    if (!snapshot.path || !existsSync(snapshot.path)) return null;
    return {
      id: snapshot.id,
      kind: "file",
      title: snapshot.title,
      subtitle: snapshot.subtitle,
      score,
      path: snapshot.path,
      pinned: true,
    } satisfies FileMatch;
  }
  if (snapshot.kind === "plugin") {
    const payload: SearchInput =
      snapshot.payload && typeof snapshot.payload === "object"
        ? (snapshot.payload as SearchInput)
        : { type: "text", data: "" };
    return {
      id: snapshot.id,
      kind: "plugin",
      title: snapshot.title,
      subtitle: snapshot.subtitle,
      score,
      pluginId: snapshot.pluginId ?? "",
      featureCode: snapshot.featureCode ?? "",
      commandType: (snapshot.commandType ?? "base") as CommandType,
      payload,
      iconPath: snapshot.iconPath,
      mainHide: snapshot.mainHide === true,
      pinned: true,
    } satisfies CommandMatch;
  }
  return {
    id: snapshot.id,
    kind: "builtin",
    action: snapshot.action ?? "settings",
    title: snapshot.title,
    subtitle: snapshot.subtitle,
    score,
    payload: typeof snapshot.payload === "string" ? snapshot.payload : undefined,
    pinned: true,
  } satisfies BuiltinMatch;
}

function applyLoginSetting(settings: AppSettings): void {
  app.setLoginItemSettings({ openAtLogin: settings.launchAtLogin });
}

async function registerHotkey(
  settings: AppSettings,
  helper: MouseHelper,
  helperReady: boolean,
): Promise<void> {
  globalShortcut.unregisterAll();
  registeredHotkey = "";
  const wantsNativeAltSpace =
    settings.hotkey.replace(/\s/g, "").toLowerCase() === "alt+space";
  if (helperReady) {
    try {
      await helper.setAltSpaceEnabled(wantsNativeAltSpace);
    } catch {
      helperReady = false;
    }
  }
  if (wantsNativeAltSpace && helperReady) {
    registeredHotkey = "Alt+Space";
    return;
  }
  if (globalShortcut.register(settings.hotkey, () => summonLauncher())) {
    registeredHotkey = settings.hotkey;
    return;
  }
  if (settings.hotkey !== "Control+Space") {
    if (globalShortcut.register("Control+Space", () => summonLauncher())) {
      registeredHotkey = "Control+Space";
    }
  }
}

/**
 * Register both the launcher hotkey and the screenshot hotkey. registerHotkey
 * calls unregisterAll first, so the screenshot shortcut must be (re)registered
 * afterwards or it would be wiped whenever the launcher hotkey is refreshed.
 */
async function applyHotkeys(
  settings: AppSettings,
  helper: MouseHelper,
  helperReady: boolean,
): Promise<void> {
  await registerHotkey(settings, helper, helperReady);
  registeredScreenshotHotkey = screenshot
    ? screenshot.registerHotkey(settings.screenshotHotkey)
    : "";
  registeredTopmostHotkey = "";
  const topmostHotkey = settings.topmostHotkey;
  if (topmostHotkey && helperReady) {
    try {
      const ok = globalShortcut.register(topmostHotkey, () => {
        void toggleForegroundTopmost(helper);
      });
      if (ok) registeredTopmostHotkey = topmostHotkey;
    } catch {
      // Invalid accelerator string: leave the hotkey unregistered.
    }
  }
  registeredClipboardHotkey = "";
  const clipboardHotkey = settings.clipboardEnabled ? settings.clipboardHotkey : "";
  if (clipboardHotkey) {
    try {
      if (globalShortcut.register(clipboardHotkey, () => openClipboardHistory())) {
        registeredClipboardHotkey = clipboardHotkey;
      }
    } catch {
      // Invalid accelerator string: leave the hotkey unregistered.
    }
  }
  failedBindingHotkeys = [];
  for (const binding of settings.shortcutBindings) {
    if (!binding.hotkey) continue;
    let ok = false;
    try {
      ok = globalShortcut.register(binding.hotkey, () => runBoundShortcut(binding));
    } catch {
      ok = false;
    }
    if (!ok) failedBindingHotkeys.push(binding.hotkey);
  }
  registeredSuperPanelHotkey = "";
  const superPanelHotkey = helperReady ? settings.superPanelHotkey : "";
  if (superPanelHotkey) {
    try {
      if (globalShortcut.register(superPanelHotkey, () => openSuperPanel("hotkey"))) {
        registeredSuperPanelHotkey = superPanelHotkey;
      }
    } catch {
      // Invalid accelerator string: leave the hotkey unregistered.
    }
  }
}

interface TopmostResult {
  ok: boolean;
  topmost: boolean;
  hwnd: string;
  title: string;
  error?: string;
}

/** User-facing text for a setTopmost result (toast / notification). */
function topmostMessage(result: TopmostResult): string {
  if (result.ok) {
    return result.topmost ? `已置顶：${result.title}` : `已取消置顶：${result.title}`;
  }
  if (result.error === "access-denied") return "无法置顶以管理员身份运行的窗口";
  if (result.error === "not-responding") return "目标窗口未响应，无法置顶";
  return "置顶失败";
}

/** Toggle always-on-top for the window under the user (global hotkey). */
async function toggleForegroundTopmost(helper: MouseHelper): Promise<void> {
  let message: string;
  try {
    message = topmostMessage(await helper.setTopmost("foreground", "toggle"));
  } catch {
    message = "置顶失败";
  }
  if (Notification.isSupported()) {
    new Notification({ title: "Dockwisp", body: message, silent: true }).show();
  }
}

async function createTray(): Promise<void> {
  let icon = nativeImage.createFromDataURL(TRAY_ICON_DATA_URL);
  if (icon.isEmpty()) {
    icon = await app.getFileIcon(process.execPath, { size: "small" });
  }
  tray = new Tray(icon);
  tray.setToolTip("Dockwisp");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "打开 Dockwisp", click: () => summonLauncher() },
      { label: "截图", click: () => void screenshot?.open(true) },
      { label: "设置", click: () => summonLauncher(true) },
      { type: "separator" },
      {
        label: "退出",
        click: () => {
          quitting = true;
          app.quit();
        },
      },
    ]),
  );
  tray.on("click", () => summonLauncher());
}

registerVideoMediaScheme();

void app.whenReady().then(async () => {
  const smokeTest = process.argv.includes("--smoke-test");
  const ocrSmokeTestPath = process.argv
    .find((item) => item.startsWith("--ocr-smoke-test="))
    ?.slice(17);
  const devMode = process.argv.includes("--dev");
  const captureUiPath = process.argv.find((item) => item.startsWith("--capture-ui="))?.slice(13);
  const captureSettingsPath = process.argv
    .find((item) => item.startsWith("--capture-settings="))
    ?.slice(19);
  // Icons are extracted, encoded and cached in a background utility process,
  // so parsing executables or encoding PNGs never blocks the main thread.
  iconService = new IconService({
    cacheFile: path.join(app.getPath("userData"), "icon-cache.json"),
    shellIcon: shellIconDataUrl,
  });
  // Shell icon lookup can take seconds on an unhealthy/RDP shell. Warm it in
  // the background; searches use the existing SVG fallback until it finishes.
  // Never make keyboard input wait for unrelated system-command decoration.
  void warmSystemIcons();
  // Main-thread stalls freeze search input whatever their cause; log the long
  // ones so a reported hitch can be matched to what ran at that moment.
  if (!smokeTest && !ocrSmokeTestPath) {
    let lastTick = Date.now();
    setInterval(() => {
      const now = Date.now();
      const stall = now - lastTick - MAIN_STALL_PROBE_MS;
      lastTick = now;
      if (stall > MAIN_STALL_LOG_MS) diagLog("search", `main thread stalled ${stall} ms`);
    }, MAIN_STALL_PROBE_MS).unref();
  }
  const settingsStore = new SettingsStore(app.getPath("userData"));
  getLauncherPosition = () => settingsStore.get().launcherPosition ?? undefined;
  const userPluginRoot = path.join(app.getPath("userData"), "plugins");
  mkdirSync(userPluginRoot, { recursive: true });
  const fixtureRoot = path.join(process.cwd(), "fixtures", "plugins");
  const registry = new PluginRegistry([
    userPluginRoot,
    ...settingsStore.get().pluginDirectories,
    ...(app.isPackaged ? [] : [fixtureRoot]),
  ]);
  registry.reload();
  const packageInstaller = new PluginPackageInstaller(userPluginRoot);

  const startAppsCache = path.join(app.getPath("userData"), "start-apps.json");
  let startApps = loadCachedStartApps(startAppsCache);
  const installedAppsCache = path.join(app.getPath("userData"), "installed-apps.json");
  let installedApps = loadCachedInstalledApps(installedAppsCache);
  const rebuildApplications = (): AppEntry[] =>
    buildApplicationIndex(
      settingsStore.get().customLaunchItems,
      pinnedAppPaths(settingsStore.get().pinnedMatches),
      startApps,
      installedApps,
    );
  const rebuildApplicationsAsync = (): Promise<AppEntry[]> =>
    buildApplicationIndexAsync(
      settingsStore.get().customLaunchItems,
      pinnedAppPaths(settingsStore.get().pinnedMatches),
      startApps,
      installedApps,
    );
  let applications = rebuildApplications();
  let commands = registry.getCommands();
  registry.on("changed", () => {
    commands = registry.getCommands();
    launcher?.webContents.send("launcher:index-updated");
  });

  let launcherDialogDepth = 0;
  // The 本地内容 page stays open while the user drags files in from Explorer.
  let launcherSettingsKeepOpen = false;
  // Native dialogs parented to the launcher blur it; keep it open meanwhile.
  const withLauncherDialog = async <T>(show: () => Promise<T>): Promise<T> => {
    launcherDialogDepth += 1;
    try {
      return await show();
    } finally {
      launcherDialogDepth -= 1;
    }
  };
  const launcherBackground = (): string => {
    const theme = settingsStore.get().theme;
    const dark = theme === "system" ? nativeTheme.shouldUseDarkColors : theme === "dark";
    return dark ? "#1b1c23" : "#f6f7fa";
  };
  // Per-window listeners live in attachLauncherListeners so a launcher rebuilt
  // for a Remote Desktop switch gets the same wiring.
  let attachLauncherListeners: (window: BrowserWindow) => void = () => undefined;
  const buildLauncher = (opaque?: boolean): BrowserWindow => {
    const window = createLauncherWindow(() => launcherDialogDepth > 0 || launcherSettingsKeepOpen, {
      // Remote sessions get an opaque launcher; match its background to the theme.
      opaque,
      opaqueBackground: launcherBackground(),
    });
    window.on("close", (event) => {
      if (!quitting) {
        event.preventDefault();
        window.hide();
      }
    });
    attachLauncherListeners(window);
    return window;
  };
  launcher = buildLauncher();

  // Warm icons for pinned entries off the critical path. Everything else is
  // resolved lazily through the background worker and then served from its
  // on-disk cache, so startup does not read every app's executable.
  if (!smokeTest && !ocrSmokeTestPath && !captureUiPath && !captureSettingsPath) {
    setTimeout(() => {
      if (!iconService) return;
      const paths: string[] = [];
      for (const item of settingsStore.get().pinnedMatches) {
        if (item.path) paths.push(item.path);
        const indexed = applications.find((entry) => entry.id === item.id);
        if (indexed?.iconPath) paths.push(indexed.iconPath);
      }
      iconService.prewarm(paths);
    }, 2_500).unref();
  }

  // Only an explicit drag of the search bar (and "还原默认位置") changes the
  // saved position. Showing, resizing, the hub and quitting never write it.
  const persistLauncherPosition = (): void => {
    const { layout, compactOrigin } = launcherGeometry;
    const { x, y } = layout.width === LAUNCHER_WIDTH ? layout : compactOrigin ?? layout;
    const current = settingsStore.get().launcherPosition;
    if (current && current.x === x && current.y === y) return;
    settingsStore.update({ launcherPosition: { x, y } });
  };
  let launcherDragState: {
    originX: number;
    originY: number;
    startX: number;
    startY: number;
  } | null = null;
  // `moved` fires only when the user moved the window natively (the hub's title
  // bar, or Windows shortcuts); programmatic setBounds does not emit it. Follow
  // the new top-left so later resizes start there; the size stays logical.
  const followNativeMove = (): void => {
    if (!launcher || launcher.isDestroyed() || launcherDragState || launcherBoundsAnimation) return;
    const [x, y] = launcher.getPosition();
    if (x < -10_000 || y < -10_000) return;
    // Our own setBounds may read back a pixel off on scaled displays.
    const applied = launcherAppliedBounds;
    if (Math.abs(x - applied.x) <= 2 && Math.abs(y - applied.y) <= 2) return;
    launcherGeometry = planLauncherMove(
      launcherGeometry,
      { x, y },
      LAUNCHER_WIDTH,
      launcherWorkAreas(),
      cursorWorkArea(),
    );
    launcherAppliedBounds = { ...launcherGeometry.layout };
  };
  const onLauncherHide = (): void => {
    if (!launcherDragState) return;
    launcherDragState = null;
    persistLauncherPosition();
  };
  launcher.on("moved", followNativeMove);
  launcher.on("hide", onLauncherHide);
  attachLauncherListeners = (window) => {
    window.on("moved", followNativeMove);
    window.on("hide", onLauncherHide);
  };

  // Custom drag from the renderer: the search bar is a normal DOM element, so
  // holding anywhere (except the settings icon) can move the window while the
  // input still supports clicking/caret placement. Window positions use DIP,
  // matching screen coordinates reported by pointer events.
  ipcMain.on("launcher:drag-start", (event, x: unknown, y: unknown) => {
    if (!launcher || launcher.isDestroyed() || event.sender !== launcher.webContents) return;
    if (!settingsStore.get().windowDragEnabled) return;
    if (typeof x !== "number" || typeof y !== "number") return;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return;
    stopLauncherAnimation();
    // Use the real cursor position (DIP) rather than relying on the renderer's
    // CSS-pixel coordinates; this stays correct across mixed-DPI monitors.
    const cursor = screen.getCursorScreenPoint();
    launcherDragState = {
      originX: launcherGeometry.layout.x,
      originY: launcherGeometry.layout.y,
      startX: cursor.x,
      startY: cursor.y,
    };
  });
  ipcMain.on("launcher:drag-move", (event) => {
    if (!launcher || launcher.isDestroyed() || !launcherDragState) return;
    if (event.sender !== launcher.webContents) return;
    const cursor = screen.getCursorScreenPoint();
    // The size comes from the logical geometry, never from getBounds(), so a
    // scaled display cannot grow the window while it is dragged. The compact
    // bar re-fits its result list to the room below the new position.
    launcherGeometry = planLauncherMove(
      launcherGeometry,
      {
        x: launcherDragState.originX + (cursor.x - launcherDragState.startX),
        y: launcherDragState.originY + (cursor.y - launcherDragState.startY),
      },
      LAUNCHER_WIDTH,
      launcherWorkAreas(),
      cursorWorkArea(),
    );
    applyLauncherBounds(launcherGeometry.layout);
  });
  ipcMain.on("launcher:drag-end", (event) => {
    if (!launcherDragState) return;
    if (!launcher || launcher.isDestroyed() || event.sender !== launcher.webContents) return;
    launcherDragState = null;
    persistLauncherPosition();
  });
  ipcMain.on("launcher:set-settings-keep-open", (event, keepOpen: unknown) => {
    if (!launcher || launcher.isDestroyed() || event.sender !== launcher.webContents) return;
    if (typeof keepOpen !== "boolean") return;
    launcherSettingsKeepOpen = keepOpen;
  });

  const helper = new MouseHelper(
    MouseHelper.resolveExecutable(app.isPackaged, process.resourcesPath),
  );
  // The smoke test must not install global input hooks on the user's desktop.
  const helperStarted = helper.start(smokeTest ? ["--dry-run"] : []);
  const helperReady = helperStarted && (await helper.waitUntilReady());
  const focusLauncher = (): Promise<unknown> | undefined => {
    if (!launcher || launcher.isDestroyed()) return undefined;
    // A background process cannot reliably take the foreground from a global
    // hotkey. The input helper still owns the key event, so ask it to activate
    // the window after Electron has shown it. The promise settles once the
    // helper answered, so callers can focus the page after the switch.
    const handle = launcher.getNativeWindowHandle();
    const nativeHandle =
      handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
    return helper.focusWindow(nativeHandle).catch(() => undefined);
  };
  const prepareLauncherWindow = (): void => {
    if (!launcher || launcher.isDestroyed()) return;
    const handle = launcher.getNativeWindowHandle();
    const nativeHandle =
      handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
    // Disable the DWM fade animation so summoning the launcher does not flash.
    void helper.prepareWindow(nativeHandle).catch(() => undefined);
  };
  prepareLauncherWindow();
  activateLauncher = focusLauncher;
  // The window the user was in before summoning the launcher (paste target).
  let previousForeground: string | null = null;
  captureForeground = () => {
    if (!helperReady || !launcher || launcher.isDestroyed()) return;
    const handle = launcher.getNativeWindowHandle();
    const own = String(handle.length >= 8 ? handle.readBigUInt64LE(0) : handle.readUInt32LE(0));
    void helper
      .getForegroundWindow()
      .then((window) => {
        if (window && window.hwnd !== own) previousForeground = window.hwnd;
      })
      .catch(() => undefined);
  };
  // Transparency is fixed when a window is created, and a transparent launcher
  // may never appear over Remote Desktop. Dockwisp often keeps running while
  // the session moves between the console and RDP, so follow the live state
  // from the helper and rebuild the launcher when it no longer matches.
  let remoteCheck: Promise<void> | null = null;
  const syncLauncherWithSession = (): Promise<void> => {
    if (remoteCheck) return remoteCheck;
    remoteCheck = (async () => {
      const remote = await helper.isRemoteSession().catch(() => null);
      const current = launcher;
      if (remote === null || quitting || !current || current.isDestroyed()) return;
      if (isOpaqueLauncher(current) === remote) return;
      diagLog("everything", `session remote=${remote}; rebuilding launcher`);
      const wasVisible = current.isVisible();
      stopLauncherAnimation();
      launcherDragState = null;
      // The new window starts as a 64px compact bar with a fresh search page.
      launcherSettingsKeepOpen = false;
      launcher = buildLauncher(remote);
      launcherGeometry = launcherGeometryAfterRebuild(launcherGeometry, LAUNCHER_WIDTH);
      launcherAppliedBounds = { ...launcherGeometry.layout };
      current.destroy();
      prepareLauncherWindow();
      if (wasVisible) summonLauncher();
    })().finally(() => {
      remoteCheck = null;
    });
    return remoteCheck;
  };
  if (helperReady) await syncLauncherWithSession();
  helper.on("session-change", () => void syncLauncherWithSession());
  // Fallback for when the launcher never received focus (so no blur fires):
  // hide it on any left/right click outside its bounds.
  helper.on("click", (rawPoint: { x: number; y: number }) => {
    if (!launcher || launcher.isDestroyed() || !launcher.isVisible()) return;
    if (
      launcherDialogDepth > 0 ||
      launcherSettingsKeepOpen ||
      launcher.webContents.isDevToolsOpened()
    ) {
      return;
    }
    const bounds = launcher.getBounds();
    // Still parked off-screen during the reveal; not really shown yet.
    if (bounds.x < -10_000 || bounds.y < -10_000) return;
    const point = screen.screenToDipPoint(rawPoint);
    const inside =
      point.x >= bounds.x &&
      point.x < bounds.x + bounds.width &&
      point.y >= bounds.y &&
      point.y < bounds.y + bounds.height;
    if (!inside) launcher.hide();
  });
  helper.on("hotkey", () => {
    if (
      settingsStore.get().hotkey.replace(/\s/g, "").toLowerCase() ===
      "alt+space"
    ) {
      // showLauncher activates the window through the helper and focuses the
      // page afterwards. During the off-screen reveal it waits 120 ms first,
      // so claim the foreground right away too, while the Alt+Space input is
      // fresh; the reveal activates again once the window is in place.
      summonLauncher();
      if (launcher && !launcher.isDestroyed() && launcher.getBounds().x < -10_000) {
        void focusLauncher();
      }
    }
  });
  const translation = new TranslationController(helper, settingsStore);
  const pluginHost = new PluginHost(registry, () => launcher, helper);
  const lastMatches = new Map<string, SearchMatch>();
  // The port row armed by a first Enter (second Enter on it ends the process).
  let pendingKill: KillTicket | null = null;
  const currency = new CurrencyRates(app.getPath("userData"));
  const usage = new UsageStore(path.join(app.getPath("userData"), "usage.json"));

  diagLog(
    "everything",
    `app start v${app.getVersion()} packaged=${app.isPackaged} argv=${JSON.stringify(process.argv.slice(1))}`,
  );
  const everythingRunDir = path.join(app.getPath("userData"), "everything");
  const fileSearch = new FileSearch(
    FileSearch.resolveExecutable(app.isPackaged, process.resourcesPath),
    path.join(everythingRunDir, "Everything.exe"),
    path.join(app.getPath("userData"), "everything.ini"),
    path.join(app.getPath("userData"), "everything.db"),
    () => {
      const roots = new Set<string>();
      for (const key of ["desktop", "downloads", "documents"] as const) {
        try {
          roots.add(app.getPath(key));
        } catch {
          // Some paths may be unavailable in a given environment.
        }
      }
      for (const item of settingsStore.get().customLaunchItems) {
        try {
          if (statSync(item).isDirectory()) roots.add(item);
        } catch {
          // Ignore missing custom directories.
        }
      }
      return [...roots];
    },
    path.dirname(FileSearch.resolvePortable(app.isPackaged, process.resourcesPath)),
  );

  // Warm up the Everything provider shortly after startup so the first file
  // search does not pay the spawn/index latency. Skip in test/capture modes to
  // avoid launching Everything in automated environments.
  if (!smokeTest && !ocrSmokeTestPath && !captureUiPath && !captureSettingsPath) {
    setTimeout(() => void fileSearch.warmUp(), 1_200);
  }

  const rememberMatches = (matches: SearchMatch[], append = false): void => {
    if (!append) lastMatches.clear();
    for (const match of matches) lastMatches.set(match.id, match);
  };

  /**
   * Rebuild the in-memory app index after an external install/uninstall. The
   * folder walk is asynchronous; overlapping requests share one rebuild and a
   * request made during a rebuild queues exactly one more.
   */
  let applicationsRebuild: Promise<void> | null = null;
  let applicationsRebuildQueued = false;
  const refreshApplications = (): Promise<void> => {
    if (applicationsRebuild) {
      applicationsRebuildQueued = true;
      return applicationsRebuild;
    }
    const started = Date.now();
    applicationsRebuild = rebuildApplicationsAsync()
      .then((fresh) => {
        applications = fresh;
        const elapsed = Date.now() - started;
        if (elapsed > SLOW_SEARCH_LOG_MS) {
          diagLog("search", `app index rebuilt in ${elapsed} ms (${fresh.length} entries)`);
        }
        launcher?.webContents.send("launcher:index-updated");
      })
      .catch(() => {})
      .finally(() => {
        applicationsRebuild = null;
        if (applicationsRebuildQueued) {
          applicationsRebuildQueued = false;
          void refreshApplications();
        }
      });
    return applicationsRebuild;
  };
  const sameStartApps = (left: ResolvedStartApp[], right: ResolvedStartApp[]): boolean =>
    JSON.stringify(left) === JSON.stringify(right);
  const sameInstalledApps = (left: InstalledApp[], right: InstalledApp[]): boolean =>
    JSON.stringify(left) === JSON.stringify(right);
  const updateStartApps = (fresh: ResolvedStartApp[]): void => {
    if (fresh.length === 0 || sameStartApps(fresh, startApps)) return;
    startApps = fresh;
    void refreshApplications();
  };
  const updateInstalledApps = (fresh: InstalledApp[]): void => {
    if (fresh.length === 0 || sameInstalledApps(fresh, installedApps)) return;
    installedApps = fresh;
    void refreshApplications();
  };
  const refreshWindowsApps = async (): Promise<void> => {
    try {
      updateStartApps(await refreshStartApps(startAppsCache));
    } catch {
      // Keep the cached Start Apps list when enumeration fails.
    }
    try {
      updateInstalledApps(await refreshInstalledApps(installedAppsCache));
    } catch {
      // Keep the cached discovered apps list when enumeration fails.
    }
  };
  if (!smokeTest && !ocrSmokeTestPath) {
    // The cached lists load immediately; these refreshes only pick up changes
    // since the last run. The uninstall-registry scan is cheap and gives apps
    // installed without shortcuts a fast first-launch refresh. The heavier
    // Get-StartApps run waits until first searches are out of the way.
    setTimeout(() => {
      void refreshInstalledApps(installedAppsCache)
        .then(updateInstalledApps)
        .catch(() => {});
    }, INSTALLED_APPS_STARTUP_DELAY_MS);
    setTimeout(() => {
      void refreshStartApps(startAppsCache)
        .then(updateStartApps)
        .catch(() => {});
    }, START_APPS_STARTUP_DELAY_MS);
  }

  // New installs drop shortcuts into the Start Menu / desktop: rescan those
  // right away, then re-enumerate Start Apps (localized names, UWP entries)
  // and uninstall-registry apps when a Start Menu folder changed. Refreshes run
  // one at a time, at most once per START_APPS_MIN_INTERVAL_MS; requests in
  // between collapse into one.
  let windowsAppsRefreshing = false;
  let windowsAppsRefreshTimer: NodeJS.Timeout | null = null;
  let lastWindowsAppsRefresh = 0;
  const refreshWindowsAppsInBackground = (): void => {
    if (windowsAppsRefreshTimer) return;
    const wait = Math.max(
      0,
      lastWindowsAppsRefresh + START_APPS_MIN_INTERVAL_MS - Date.now(),
      windowsAppsRefreshing ? START_APPS_MIN_INTERVAL_MS : 0,
    );
    windowsAppsRefreshTimer = setTimeout(() => {
      windowsAppsRefreshTimer = null;
      if (windowsAppsRefreshing) {
        refreshWindowsAppsInBackground();
        return;
      }
      windowsAppsRefreshing = true;
      void refreshWindowsApps().finally(() => {
        windowsAppsRefreshing = false;
        lastWindowsAppsRefresh = Date.now();
      });
    }, wait);
  };
  const stopAppIndexWatch =
    !smokeTest && !ocrSmokeTestPath && process.platform === "win32"
      ? watchAppIndexRoots((change) => {
          void refreshApplications();
          if (change.startMenu) refreshWindowsAppsInBackground();
        })
      : () => undefined;
  app.on("will-quit", () => {
    stopAppIndexWatch();
    if (windowsAppsRefreshTimer) clearTimeout(windowsAppsRefreshTimer);
  });

  /**
   * A stale result (for example an app uninstalled while Dockwisp was running)
   * fails to open. Rebuild the app index and invalidate file results so the next
   * search no longer lists the removed path.
   */
  const refreshAfterOpenFailure = (): void => {
    refreshApplications();
    fileSearch.invalidate();
  };

  /**
   * Whether an app/file result points at something that no longer exists: a
   * deleted file, a shortcut whose target was uninstalled, or a KnownFolder
   * Start App whose executable is gone. UWP ids cannot be checked cheaply and
   * network targets could block, so both count as valid.
   */
  const isStaleTarget = (filePath: string): boolean => {
    if (isShellAppPath(filePath)) {
      const appId = shellAppTarget(filePath);
      if (isUwpAppId(appId)) return false;
      const resolved = resolveKnownFolderPath(appId);
      return resolved ? !existsSync(resolved) : false;
    }
    if (!existsSync(filePath)) return true;
    if (path.extname(filePath).toLowerCase() !== ".lnk") return false;
    try {
      const target = shell.readShortcutLink(filePath).target;
      return Boolean(
        target && path.isAbsolute(target) && !target.startsWith("\\\\") && !existsSync(target),
      );
    } catch {
      return false;
    }
  };

  /** Drop a stale result from the current session; a restart re-indexes. */
  const pruneStaleMatch = (match: AppMatch | FileMatch): string => {
    lastMatches.delete(match.id);
    const key = match.path.toLowerCase();
    applications = applications.filter((entry) => entry.path.toLowerCase() !== key);
    if (match.kind === "file") fileSearch.invalidate();
    return `「${match.title}」已失效（可能已卸载或删除），已从结果中移除`;
  };

  const addCustomItems = (
    rawPaths: string[],
    options: MergeCustomItemOptions,
  ): ReturnType<typeof mergeCustomItems> => {
    const current = settingsStore.get();
    const result = mergeCustomItems(current.customLaunchItems, rawPaths, options);
    if (result.added.length > 0) {
      settingsStore.update({ customLaunchItems: result.paths });
      refreshApplications();
      fileSearch.invalidate();
    }
    return result;
  };

  const currentCustomItems = () =>
    describeCustomItems(settingsStore.get().customLaunchItems);

  /** Build the pinned home page from stored snapshots, with refreshed icons. */
  const withIndexedIcon = (item: SearchMatch): SearchMatch => {
    // Snapshots do not store icons; reuse the indexed app's icon (UWP logos).
    if (item.kind !== "app" || item.iconPath) return item;
    const key = item.path.toLowerCase();
    const indexed = applications.find((entry) => entry.path.toLowerCase() === key);
    return indexed?.iconPath ? { ...item, iconPath: indexed.iconPath } : item;
  };

  // Results bound to an alias typed in the search box.
  const aliasMatches = (query: string): SearchMatch[] =>
    matchAliases(settingsStore.get().shortcutBindings, query)
      .map(({ binding, score }) => {
        const live = pinnedToMatch(binding.target, 0);
        if (!live) return null;
        return {
          ...withIndexedIcon(live),
          pinned: settingsStore.get().pinnedMatches.some((item) => item.id === live.id),
          score,
          subtitle: `别名 ${binding.alias} · ${live.subtitle}`,
        } as SearchMatch;
      })
      .filter((item): item is SearchMatch => item !== null);

  const homeMatches = async (): Promise<SearchMatch[]> => {
    const pinned = settingsStore.get().pinnedMatches;
    const live = pinned
      .map((snapshot, index) => pinnedToMatch(snapshot, index))
      .filter((item): item is SearchMatch => item !== null)
      .map(withIndexedIcon);
    rememberMatches(live);
    const candidates = await clipboardCandidateMatches();
    rememberMatches(candidates);
    return serializeMatches([...candidates, ...live]);
  };

  // Actions for something copied in the last ~10 s, shown above the home page.
  // They are suggestions only: nothing is typed into the search box.
  const clipboardCandidateMatches = async (): Promise<BuiltinMatch[]> => {
    const content = await clipboardHistory
      .recentContent(CLIPBOARD_CANDIDATE_WINDOW_MS)
      .catch(() => null);
    if (!content) return [];
    // Async, time-limited existence check: the home page renders on every
    // summon, and existsSync on an offline share would freeze it.
    let candidates = clipboardCandidates(content, () => true);
    if (
      content.kind === "text" &&
      candidates[0]?.type === "path-open" &&
      !(await pathExistsSoon(candidates[0].value))
    ) {
      candidates = [];
    }
    return candidates.map(
      (candidate, index) => ({
        id: `candidate:${candidate.type}`,
        kind: "builtin" as const,
        action: "clipboard-candidate" as const,
        title: candidate.title,
        subtitle: candidate.subtitle,
        score: 9_000 - index,
        payload: JSON.stringify({ type: candidate.type, value: candidate.value }),
        iconUrl: CLIPBOARD_ICON_URL,
      }),
    );
  };

  const phraseMatches = (query: string): BuiltinMatch[] =>
    matchQuickPhrases(settingsStore.get().quickPhrases, query)
      .slice(0, 8)
      .map(({ phrase, score }) => ({
        id: `phrase:${phrase.id}`,
        kind: "builtin" as const,
        action: "phrase-paste" as const,
        title: phrase.title || phrase.abbr,
        subtitle: `快捷短语${phrase.abbr ? ` · ${phrase.abbr}` : ""} · ${phrase.content
          .replace(/\s+/g, " ")
          .slice(0, 60)}`,
        score,
        payload: phrase.id,
        iconUrl: PHRASE_ICON_URL,
      }));

  const pastePhrase = async (phraseId: string): Promise<boolean> => {
    const phrase = settingsStore.get().quickPhrases.find((item) => item.id === phraseId);
    if (!phrase) throw new Error("该快捷短语已被删除");
    const text = expandPhrase(phrase.content, { now: new Date(), clipboard: () => clipboard.readText() });
    launcher?.hide();
    const result = await clipboardHistory.pasteText(text, previousForeground);
    if (!result.ok && Notification.isSupported()) {
      new Notification({ title: "Dockwisp 快捷短语", body: result.message ?? "粘贴失败" }).show();
    }
    return result.ok;
  };

  const clipboardMatches = (query: string): BuiltinMatch[] => {
    if (!settingsStore.get().clipboardEnabled) {
      return [
        {
          id: "status:clipboard-disabled",
          kind: "builtin",
          action: "info",
          title: "剪贴板历史已关闭",
          subtitle: "可在 设置 → 剪贴板历史 中开启",
          score: 9999,
          iconUrl: CLIPBOARD_ICON_URL,
        },
      ];
    }
    const entries = clipboardHistory.search(query, 80);
    if (entries.length === 0) {
      return [
        {
          id: "status:clipboard-empty",
          kind: "builtin",
          action: "info",
          title: query ? "没有匹配的剪贴板记录" : "剪贴板历史为空",
          subtitle: query ? "换个关键词试试" : "复制文本、文件或图片后会出现在这里",
          score: 9999,
          iconUrl: CLIPBOARD_ICON_URL,
        },
      ];
    }
    const now = Date.now();
    return entries.map((entry, index) => {
      const when = relativeTime(entry.copiedAt, now);
      const detail =
        entry.kind === "files"
          ? `${entry.files?.length ?? 0} 个文件 · ${entry.files?.[0] ?? ""}`
          : entry.kind === "image"
            ? "图片"
            : `${(entry.text ?? "").length} 字`;
      return {
        id: `clipboard:${entry.id}`,
        kind: "builtin" as const,
        action: "clipboard-paste" as const,
        title: clipboardPreview(entry) || "（空白文本）",
        subtitle: `${when} · ${detail} · 回车粘贴`,
        score: 5_000 - index,
        payload: entry.id,
        iconUrl:
          entry.kind === "image"
            ? entry.thumbnail ?? CLIPBOARD_ICON_URL
            : entry.kind === "files"
              ? FILES_ICON_URL
              : CLIPBOARD_ICON_URL,
      };
    });
  };

  /**
   * "端口 8080" / "port 8080": list the processes holding that port. netstat
   * and the PID lookup run asynchronously (cached for a second or two, so
   * typing does not spawn a process per keystroke). Ending a process is a
   * two-step Enter, confirmed by `killConfirmStep` in runMatch.
   */
  const portMatches = async (text: string): Promise<BuiltinMatch[] | null> => {
    const parsed = parsePortQuery(text);
    if (!parsed) return null;
    if (parsed.error) {
      return [
        {
          id: "status:port-invalid",
          kind: "builtin",
          action: "info",
          title: "端口号无效",
          subtitle: parsed.error,
          score: 9_999,
          iconUrl: PORT_ICON_URL,
        },
      ];
    }
    if (parsed.port === null) {
      // Bare "端口" / "port" keeps normal matching, so the feature entry itself
      // stays visible; once the mode switch adds the trailing space, explain
      // what to type next.
      if (!/\s$/.test(text)) return null;
      return [
        {
          id: "status:port-hint",
          kind: "builtin",
          action: "info",
          title: "输入端口号查看占用",
          subtitle: "例如“端口 8080”或“端口 3000”",
          score: 9_999,
          iconUrl: PORT_ICON_URL,
        },
      ];
    }
    const port = parsed.port;
    const lookup = await lookupPort(port);
    if (lookup.error) {
      return [
        {
          id: "status:port-error",
          kind: "builtin",
          action: "info",
          title: "无法读取端口占用",
          subtitle: lookup.error,
          score: 9_999,
          iconUrl: PORT_ICON_URL,
        },
      ];
    }
    if (lookup.groups.length === 0) {
      return [
        {
          id: "status:port-free",
          kind: "builtin",
          action: "info",
          title: `端口 ${port} 当前没有被占用`,
          subtitle: "没有进程在监听这个端口",
          score: 9_999,
          iconUrl: PORT_ICON_URL,
        },
      ];
    }
    let score = 6_000;
    return lookup.groups.map((group) => {
      const row = describePortGroup(group, port);
      const match: BuiltinMatch = {
        id: `port:${port}:${group.protocol}:${group.pid}:${group.state}`,
        kind: "builtin",
        action: "port-kill",
        title: row.title,
        subtitle: row.subtitle,
        score,
        payload: JSON.stringify({
          pid: group.pid,
          port,
          protocol: group.protocol,
          process: group.process,
          blocked: row.blocked,
        }),
        iconUrl: PORT_ICON_URL,
      };
      score -= 1;
      return match;
    });
  };

  /**
   * "ip": local IPv4/IPv6 with adapter names and MACs, one row per address
   * (Enter copies it). The public address is never fetched here; a separate
   * "查询外网 IP" row does it on request.
   */
  const ipMatches = async (text: string): Promise<BuiltinMatch[] | null> => {
    const mode = parseIpQuery(text);
    if (mode === null) return null;
    const publicRow = (score: number): BuiltinMatch => ({
      id: "ip:public",
      kind: "builtin",
      action: "ip-public",
      title: "查询外网 IP",
      subtitle: "联网查询出口 IP，只在选中时才发起请求",
      score,
      iconUrl: IP_ICON_URL,
    });
    // "外网ip" asks for the public address directly, but still only fetches it
    // after the row is chosen.
    if (mode === "public") return [publicRow(6_000)];
    const lookup = await lookupAdapters();
    const rows: BuiltinMatch[] = buildIpRows(lookup.adapters).map((row, index) => ({
      id: row.id,
      kind: "builtin" as const,
      action: "copy" as const,
      title: row.title,
      subtitle: row.subtitle,
      score: 6_000 - index,
      payload: row.copy ?? "",
      iconUrl: IP_ICON_URL,
    }));
    rows.push(publicRow(1_000));
    if (lookup.error && rows.length === 1) {
      return [
        {
          id: "status:ip-error",
          kind: "builtin",
          action: "info",
          title: "读取网卡信息失败",
          subtitle: lookup.error,
          score: 9_999,
          iconUrl: IP_ICON_URL,
        },
        ...rows,
      ];
    }
    return rows;
  };

  const rankFileMatches = (paths: string[], query: string): FileMatch[] =>
    rankFilePaths(paths, query).map((item) => ({
      id: `file:${sha1(item.path)}`,
      kind: "file" as const,
      title: item.title,
      subtitle: item.path,
      score: item.score,
      path: item.path,
    }));

  const searchWindows = async (
    query: string,
    mode: "switch" | "topmost" = "switch",
  ): Promise<BuiltinMatch[]> => {
    const windows = (await helper.listWindows()).filter((item) => item.pid !== process.pid);
    const lower = query.toLowerCase();
    const ranked = windows
      .map((item, index) => {
        const base = path.basename(item.process);
        const processName = base.replace(/\.exe$/i, "").toLowerCase();
        const baseScore = lower
          ? scoreQuery(lower, buildSearchForms(`${item.title} ${base}`))
          : 1_000 - index;
        // Typing the process name (e.g. "chrome", "openchamber") is a stronger
        // signal than a page title that merely mentions the word.
        const processScore = lower
          ? processName === lower
            ? 300
            : processName.startsWith(lower)
              ? 150
              : 0
          : 0;
        return { item, base, score: baseScore < 0 ? baseScore : baseScore + processScore };
      })
      .filter(({ score }) => score >= 0)
      .sort((left, right) => {
        // In topmost mode, windows that are already pinned come first.
        if (mode === "topmost") {
          const pinned = Number(right.item.topmost === true) - Number(left.item.topmost === true);
          if (pinned !== 0) return pinned;
        }
        return right.score - left.score;
      })
      .slice(0, 20);
    if (ranked.length === 0) {
      return [
        {
          id: mode === "topmost" ? "status:topmost-empty" : "status:window-empty",
          kind: "builtin",
          action: "info",
          title: "没有找到窗口",
          subtitle: "没有匹配的可见窗口，换个关键词试试",
          score: 9999,
        },
      ];
    }
    return ranked.map(({ item, base }, index) => {
      const topmost = item.topmost === true;
      if (mode === "topmost") {
        return {
          id: `topmost:${item.hwnd}`,
          kind: "builtin" as const,
          action: "toggle-topmost" as const,
          title: item.title,
          subtitle: topmost ? `${base} · 已置顶，回车取消` : `${base} · 回车置顶`,
          score: 1_500 - index,
          payload: item.hwnd,
          topmost,
        };
      }
      return {
        id: `window:${item.hwnd}`,
        kind: "builtin" as const,
        action: "focus-window" as const,
        title: item.title,
        subtitle: `${base} · 切换窗口`,
        score: 1_500 - index,
        payload: item.hwnd,
        topmost,
      };
    });
  };

  /** Toggle always-on-top for a listed window row; shared by execute and item-action. */
  const toggleWindowTopmost = async (
    hwnd: string | undefined,
  ): Promise<{ ok: boolean; message: string; topmost?: boolean }> => {
    let target: bigint;
    try {
      target = BigInt(hwnd ?? "");
    } catch {
      return { ok: false, message: "置顶失败" };
    }
    try {
      const result = await helper.setTopmost(target, "toggle");
      return { ok: result.ok, message: topmostMessage(result), topmost: result.topmost };
    } catch {
      return { ok: false, message: "置顶失败" };
    }
  };

  const spawnDetached = (command: string, args: string[], showWindow = false): Promise<boolean> => {
    return new Promise((resolve) => {
      try {
        // windowsHide passes SW_HIDE to the child, and GUI tools that relaunch
        // themselves (resmon.exe -> perfmon.exe /res) inherit it and stay
        // invisible; user-facing tools must therefore be spawned visibly.
        const child = spawn(command, args, {
          detached: true,
          stdio: "ignore",
          windowsHide: !showWindow,
        });
        child.once("spawn", () => resolve(true));
        child.once("error", () => resolve(false));
        child.unref();
      } catch {
        // Best-effort: a missing system binary should not crash the launcher.
        resolve(false);
      }
    });
  };

  const runSystemCommand = async (commandId: string): Promise<boolean> => {
    // Data-driven system tools (control panel pages, .msc consoles, settings
    // URIs) share one launch path; special actions keep their explicit cases.
    const definition = SYSTEM_COMMANDS.find((command) => command.id === commandId);
    if (definition?.run) {
      const run = definition.run;
      try {
        if (run.type === "uri") {
          await shell.openExternal(run.target);
        } else if (run.type === "path") {
          const error = await shell.openPath(run.target);
          if (error) throw new Error(error);
        } else {
          if (!(await spawnDetached(run.target, run.args ?? [], true))) return false;
        }
        launcher?.hide();
        return true;
      } catch {
        // A missing optional component (for example Windows Terminal on an
        // older install) should not crash; the launcher simply stays open.
        return false;
      }
    }
    switch (commandId) {
      case "lock": {
        const launched = await spawnDetached("rundll32.exe", ["user32.dll,LockWorkStation"]);
        if (launched) launcher?.hide();
        return launched;
      }
      case "sleep": {
        const launched = await spawnDetached("rundll32.exe", ["powrprof.dll,SetSuspendState", "0,1,0"]);
        if (launched) launcher?.hide();
        return launched;
      }
      case "recycle": {
        const launched = await spawnDetached("powershell.exe", [
          "-NoProfile",
          "-NonInteractive",
          "-Command",
          "Clear-RecycleBin -Force -ErrorAction SilentlyContinue",
        ]);
        if (launched) launcher?.hide();
        return launched;
      }
      case "mute":
      case "volume-up":
      case "volume-down": {
        const action = commandId === "mute" ? "mute" : commandId === "volume-up" ? "up" : "down";
        try {
          await helper.media(action);
          return true;
        } catch {
          return false;
        }
      }
      case "taskmgr": {
        const launched = await spawnDetached("taskmgr.exe", [], true);
        if (launched) launcher?.hide();
        return launched;
      }
      case "settings":
        try {
          await shell.openExternal("ms-settings:");
          launcher?.hide();
          return true;
        } catch {
          return false;
        }
      case "explorer": {
        const launched = await spawnDetached("explorer.exe", [], true);
        if (launched) launcher?.hide();
        return launched;
      }
      case "shutdown":
      case "restart": {
        const isShutdown = commandId === "shutdown";
        const confirmLabel = isShutdown ? "关机" : "重启";
        const result = await withLauncherDialog(() => dialog.showMessageBox(launcher!, {
          type: "warning",
          buttons: ["取消", confirmLabel],
          defaultId: 0,
          cancelId: 0,
          title: "确认操作",
          message: isShutdown ? "确定要关闭电脑吗？" : "确定要重新启动电脑吗？",
        }));
        if (result.response !== 1) return false;
        const launched = await spawnDetached("shutdown.exe", [isShutdown ? "/s" : "/r", "/t", "0"]);
        if (launched) launcher?.hide();
        return launched;
      }
      default:
        return false;
    }
  };

  const videoEditor = new VideoEditorController(settingsStore);
  const screenshotController = new ScreenshotController(() => launcher, settingsStore, helper, {
    openInVideoEditor: (filePath, opts) => videoEditor.open(filePath, opts),
  });
  screenshot = screenshotController;
  const hostsController = new HostsController(settingsStore);
  const diffController = new DiffController(settingsStore);
  const convertController = new ConvertController(settingsStore);
  const translateWindow = new TranslateWindowController(settingsStore);
  const lanTransfer = new LanTransferController(settingsStore);
  const eyedropper = new EyedropperController(helper);
  const tools = new ToolsController(settingsStore, screenshotController, eyedropper);
  const openTool = (id: string, text = ""): boolean => {
    switch (id) {
      case "color-picker":
        tools.openColorPicker();
        return true;
      case "ruler":
        tools.openRuler();
        return true;
      case "qrcode":
        tools.openQrCode(text);
        return true;
      case "regex":
        tools.openDevTools("regex", text);
        return true;
      case "json":
        tools.openDevTools("json", text);
        return true;
      case "notes":
        void tools.openNotes();
        return true;
      case "env":
        tools.openEnvEditor();
        return true;
      case "rename":
        tools.openBatchRename();
        return true;
      case "hash":
        tools.openFileTools("hash", parseFileList(text));
        return true;
      case "image-compress":
        tools.openFileTools("image", parseFileList(text));
        return true;
      default:
        return false;
    }
  };
  openQrCode = (text) => tools.openQrCode(text);
  if (!smokeTest && !ocrSmokeTestPath) void tools.restorePinnedNotes();
  const clipboardHistory = new ClipboardHistory(
    helper,
    path.join(app.getPath("userData"), "clipboard"),
    () => settingsStore.get().clipboardEnabled,
  );
  if (helperReady && !smokeTest && !ocrSmokeTestPath) void clipboardHistory.start();
  openClipboardHistory = () => {
    if (!launcher || launcher.isDestroyed()) return;
    summonLauncher();
    launcher.webContents.send("launcher:set-query", "剪贴板 ");
  };

  // Builtins that only switch the launcher into a search mode.
  const superPanel = new SuperPanelController(
    helper,
    settingsStore,
    async (action, { point }) => {
      const files = action.files ?? [];
      switch (action.type) {
        case "calc":
        case "json-format":
        case "copy-plain":
        case "url-encode":
        case "url-decode":
        case "copy":
        case "copy-path": {
          const written = await clipboardHistory.writeText(action.value);
          return written.ok ? { ok: true } : written;
        }
        case "translate":
          void translation.translateManual(action.value, point);
          return { ok: true };
        case "qrcode":
          tools.openQrCode(action.value);
          return { ok: true };
        case "web-search":
        case "open-url":
          if (!/^https?:\/\//i.test(action.value)) return { ok: false, message: "只能打开 http/https 链接" };
          await shell.openExternal(action.value);
          return { ok: true };
        case "open-file": {
          for (const file of files.slice(0, 20)) {
            const error = await shell.openPath(file);
            if (error) return { ok: false, message: `无法打开：${error}` };
          }
          return { ok: true };
        }
        case "reveal":
          shell.showItemInFolder(action.value);
          return { ok: true };
        case "hash":
          tools.openFileTools("hash", files);
          return { ok: true };
        case "image-compress":
          tools.openFileTools("image", files);
          return { ok: true };
        case "convert":
          convertController.open(files);
          return { ok: true };
        default:
          return { ok: false, message: "未知动作" };
      }
    },
    (window) => {
      const handle = window.getNativeWindowHandle();
      const nativeHandle = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
      void helper.focusWindow(nativeHandle).catch(() => undefined);
    },
    (message) => diagLog("superpanel", message),
  );
  openSuperPanel = (trigger) => {
    void superPanel.summon(trigger).catch((error: unknown) => {
      diagLog("superpanel", `summon failed: ${error instanceof Error ? error.message : String(error)}`);
    });
  };
  // Long right-press: the native hook reports it only while the setting is on.
  helper.on("rclick", () => openSuperPanel("long-press"));
  applyRightLongPress = (settings) => {
    if (!helperReady) return;
    void helper
      .setRightLongPress(
        rightLongPressThreshold(settings.rightLongPressSuperPanel, settings.rightLongPressMs),
      )
      .catch((error: unknown) => {
        diagLog("superpanel", `right long-press setup failed: ${error instanceof Error ? error.message : String(error)}`);
      });
  };
  applyRightLongPress(settingsStore.get());
  // Builtins that only switch the launcher into a search mode.
  const LAUNCHER_MODE_QUERIES: Partial<Record<BuiltinMatch["action"], string>> = {
    "file-search": "文件 ",
    "window-search": "窗口 ",
    "topmost-search": "置顶 ",
    "clipboard-history": "剪贴板 ",
    "port-search": "端口 ",
    "ip-search": "ip",
  };
  runBoundShortcut = (binding) => {
    const match = pinnedToMatch(binding.target, 0);
    if (!match) {
      if (Notification.isSupported()) {
        new Notification({ title: "Dockwisp 快捷键", body: `「${binding.target.title}」已不存在` }).show();
      }
      return;
    }
    if (match.kind === "builtin" && LAUNCHER_MODE_QUERIES[match.action] !== undefined) {
      summonLauncher();
      launcher?.webContents.send(
        "launcher:set-query",
        LAUNCHER_MODE_QUERIES[match.action] + (match.payload ?? ""),
      );
      return;
    }
    void (async () => {
      // A hotkey fires over the user's current window; pastes go back there.
      if (helperReady) {
        const window = await helper.getForegroundWindow().catch(() => null);
        if (window) previousForeground = window.hwnd;
      }
      await runMatch(match);
    })().catch((error: unknown) => {
      if (Notification.isSupported()) {
        new Notification({
          title: "Dockwisp 快捷键",
          body: error instanceof Error ? error.message : String(error),
        }).show();
      }
    });
  };
  const convertedOutputs = new Set<string>();
  registerUpdater({
    getWindow: () => launcher,
    onBeforeInstall: async () => {
      quitting = true;
      // Release files under resources/native so the installer can overwrite them.
      // The portable Everything now runs from a copy in userData, so there is no
      // need to stop it: the installer only replaces the bundled source.
      helper.stop();
      await new Promise((resolve) => setTimeout(resolve, 700));
    },
  });
  ipcMain.on("builtin:open", (event, id: unknown) => {
    if (!launcher || event.sender !== launcher.webContents) return;
    launcher.hide();
    if (id === "builtin:screenshot") void screenshotController.open(true);
    else if (id === "builtin:record") screenshotController.openForRecord();
    else if (id === "builtin:hosts") hostsController.open();
    else if (id === "builtin:diff") diffController.open();
    else if (id === "builtin:convert") convertController.open();
    else if (id === "builtin:translate-window") translateWindow.open();
    else if (id === "builtin:lan-transfer") lanTransfer.open();
    else if (id === "builtin:video-editor") videoEditor.open();
    else if (typeof id === "string" && id.startsWith("builtin:")) openTool(id.slice(8));
  });
  const previewController = new PreviewController(settingsStore, () => {
    // Closing a preview returns to the existing file results instead of
    // leaving the launcher hidden. The renderer keeps its result list, so a
    // focus event restores the exact previous view.
    if (!quitting) summonLauncher();
  });

  ipcMain.on("screenshot:start", (event) => {
    if (!launcher || event.sender !== launcher.webContents) return;
    void screenshotController.open(true);
  });

  ipcMain.handle("plugins:list", () => {
    const installed = registry.list().map((plugin) => ({
      id: plugin.id,
      name: plugin.manifest.pluginName,
      description: pluginDescription(plugin),
      version: plugin.manifest.version,
      featureCount: plugin.manifest.features.length,
      builtin: false,
      iconUrl: pluginIconUrl(plugin),
    }));
    return [
      {
        id: "builtin:screenshot",
        name: "截图 OCR",
        description: "区域截图、标注、OCR 与翻译，按 Enter 复制并关闭",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: SCREENSHOT_ICON_URL,
      },
      {
        id: "builtin:hosts",
        name: "hosts 切换",
        description: "多方案管理与一键切换系统 hosts",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: HOSTS_ICON_URL,
      },
      {
        id: "builtin:diff",
        name: "文本对比",
        description: "左右对比文本，高亮行/字符差异，支持搜索",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: DIFF_ICON_URL,
      },
      {
        id: "builtin:convert",
        name: "文件转换",
        description: "图片、数据、PDF、Office 与音视频格式互转",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: CONVERT_ICON_URL,
      },
      {
        id: "builtin:translate-window",
        name: "翻译",
        description: "编辑文本并翻译，支持多语种与自动检测",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: TRANSLATE_ICON_URL,
      },
      {
        id: "builtin:lan-transfer",
        name: "局域网互传",
        description: "扫码在手机与电脑之间互传文件，支持批量与打包下载",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: LAN_TRANSFER_ICON_URL,
      },
      {
        id: "builtin:video-editor",
        name: "视频工具箱",
        description: "剪切、裁剪、打码、调速，导出 MP4 / GIF / MP3（需要 ffmpeg）",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: VIDEO_EDITOR_ICON_URL,
      },
      {
        id: "builtin:port",
        name: "端口占用查询",
        description: "输入“端口 8080”列出占用进程，二次确认后结束",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: PORT_ICON_URL,
      },
      {
        id: "builtin:ip",
        name: "本机 IP 信息",
        description: "内网 IPv4 / IPv6、网卡名称与 MAC，外网 IP 按需查询",
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: IP_ICON_URL,
      },
      ...TOOL_ENTRIES.map((tool) => ({
        id: `builtin:${tool.id}`,
        name: tool.title,
        description: tool.subtitle,
        version: "内置",
        featureCount: 1,
        builtin: true,
        iconUrl: toolIconUrl(tool.icon),
      })),
      ...installed,
    ];
  });

  ipcMain.handle("launcher:search", async (_event, rawInput: unknown) => {
    const searchStarted = Date.now();
    // A new result set invalidates any half-confirmed "end process" row.
    pendingKill = null;
    const input = normalizeInput(rawInput);
    // File-search mode: text prefixed with "文件 " or "file ".
    if (input.type === "text") {
      const fileMode = input.data.match(/^(?:文件|file)\s+(.*)$/i);
      if (fileMode) {
        const query = fileMode[1].trim();
        const requestedOffset =
          rawInput && typeof rawInput === "object"
            ? (rawInput as { fileOffset?: unknown }).fileOffset
            : undefined;
        const fileOffset =
          typeof requestedOffset === "number" &&
          Number.isSafeInteger(requestedOffset) &&
          requestedOffset >= 0
            ? Math.min(requestedOffset, 0xffffffff)
            : 0;
        const filePage = async (
          matches: SearchMatch[],
          result?: Pick<FileSearchResult, "total" | "nextOffset" | "hasMore">,
        ) => ({
          matches: await serializeMatches(matches),
          filePage: {
            total: result?.total ?? matches.length,
            nextOffset: result?.nextOffset ?? fileOffset,
            hasMore: result?.hasMore === true,
          },
        });
        if (!query) {
          rememberMatches([]);
          return filePage([]);
        }
        const result = await fileSearch.query(query, fileOffset, FILE_SEARCH_PAGE_SIZE);
        if (result.status === "indexing") {
          const provider = result.provider === "system" ? "系统 Everything" : "便携版 Everything";
          const elapsedSeconds = Math.floor((result.progress?.elapsedMs ?? 0) / 1_000);
          const elapsed =
            elapsedSeconds < 60
              ? `${elapsedSeconds} 秒`
              : `${Math.floor(elapsedSeconds / 60)} 分 ${elapsedSeconds % 60} 秒`;
          const starting = result.progress?.phase === "starting";
          const match: BuiltinMatch = {
            id: "status:file-indexing",
            kind: "builtin",
            action: "file-indexing",
            title: starting ? "正在启动文件索引…" : "正在建立文件索引…",
            subtitle: `${provider} · 已用时 ${elapsed} · 完成后自动刷新`,
            score: 9999,
            payload: query,
          };
          rememberMatches([match]);
          return filePage([match]);
        }
        if (result.status === "error") {
          const match: BuiltinMatch = {
            id: "status:file-error",
            kind: "builtin",
            action: "info",
            title: "文件搜索暂不可用",
            subtitle: result.message ?? "请稍后重试",
            score: 9999,
          };
          rememberMatches([match]);
          return filePage([match]);
        }
        if (
          result.status === "fallback" &&
          result.paths.length === 0 &&
          result.hasMore !== true
        ) {
          const match: BuiltinMatch = {
            id: "status:file-empty",
            kind: "builtin",
            action: "info",
            title: "没有找到文件",
            subtitle: "Everything 暂不可用，已使用常用目录的有限索引",
            score: 9999,
          };
          rememberMatches([match]);
          return filePage([match], result);
        }
        const files = rankSearchMatches(rankFileMatches(result.paths, query), (id) => usage.boost(id)) as FileMatch[];
        rememberMatches(files, fileOffset > 0);
        return filePage(files, result);
      }
      // Window-switch mode: text prefixed with "窗口 " or "win ".
      const windowMode = input.data.match(/^(?:窗口|win)\s+(.*)$/i);
      if (windowMode) {
        const matches = rankSearchMatches(
          await searchWindows(windowMode[1].trim()),
          (id) => usage.boost(id),
        ) as BuiltinMatch[];
        rememberMatches(matches);
        return serializeMatches(matches);
      }
      // Clipboard history mode: "剪贴板 " / "clip " followed by an optional filter.
      const clipboardMode = input.data.match(/^(?:剪贴板|clip)\s+(.*)$/i);
      if (clipboardMode) {
        const matches = clipboardMatches(clipboardMode[1].trim());
        rememberMatches(matches);
        return matches;
      }
      // Topmost mode: "置顶 " / "top " picks a window to pin always-on-top.
      const topmostMode = input.data.match(/^(?:置顶|top)\s+(.*)$/i);
      if (topmostMode) {
        const matches = await searchWindows(topmostMode[1].trim(), "topmost");
        rememberMatches(matches);
        return serializeMatches(matches);
      }
      // Port mode: "端口 8080" / "port 8080" lists the processes holding it.
      const portRows = await portMatches(input.data);
      if (portRows) {
        rememberMatches(portRows);
        return serializeMatches(portRows);
      }
      // IP mode: "ip" / "本机ip" lists local addresses (public IP on request).
      const ipRows = await ipMatches(input.data);
      if (ipRows) {
        rememberMatches(ipRows);
        return serializeMatches(ipRows);
      }
      // Empty query: show only the pinned home page.
      if (!input.data.trim()) {
        return homeMatches();
      }
    }
    // Dropped / pasted files: surface "转换为 X" targets first, then plugin file
    // commands, and finally a "更多选项" entry that opens the convert window.
    if (input.type === "files") {
      const convertible = input.data
        .filter((file) => file.isFile && isConvertibleFile(file.path))
        .map((file) => file.path);
      const matches: SearchMatch[] = [];
      if (convertible.length > 0) {
        let targets: Awaited<ReturnType<ConvertController["targetsFor"]>> = [];
        try {
          targets = await convertController.targetsFor(convertible);
        } catch {
          targets = [];
        }
        const payloadFiles = JSON.stringify(convertible);
        let score = 1_260;
        for (const target of targets) {
          if (target.available === false && !target.needsDownload) continue;
          const parts: string[] = [];
          if (target.needsDownload) {
            parts.push(target.component === "pdfword" ? "首次使用需下载 PDF 转换组件" : "首次使用需下载文档转换组件");
          } else if (target.note) {
            parts.push(target.note);
          }
          if (parts.length === 0) {
            parts.push(convertible.length === 1 ? "输出到源文件同目录" : `转换 ${convertible.length} 个文件 · 输出到源文件同目录`);
          }
          matches.push({
            id: `convert-to:${target.id}`,
            kind: "builtin",
            action: "convert-to",
            title: `转换为 ${target.label}`,
            subtitle: parts.join(" · "),
            score,
            payload: JSON.stringify({ files: convertible, target: target.id, needsDownload: target.needsDownload === true }),
            iconUrl: CONVERT_ICON_URL,
          });
          score -= 1;
        }
        matches.push({
          id: "builtin:convert",
          kind: "builtin",
          action: "convert",
          title: "在文件转换窗口中打开（更多选项）",
          subtitle: "质量、尺寸与批量设置",
          score: 1_000,
          payload: payloadFiles,
          iconUrl: CONVERT_ICON_URL,
        });
      }
      // Plugin "files" commands keep working behind the convert targets.
      const sendable = input.data.filter((file) => file.isFile).map((file) => file.path);
      if (sendable.length > 0) {
        matches.push({
          id: "builtin:lan-transfer",
          kind: "builtin",
          action: "lan-transfer",
          title: sendable.length === 1 ? "发送到手机" : `发送 ${sendable.length} 个文件到手机`,
          subtitle: "局域网互传 · 手机扫码下载",
          score: 1_100,
          payload: JSON.stringify(sendable),
          iconUrl: LAN_TRANSFER_ICON_URL,
        });
      }
      const videoFile = input.data.find((file) => file.isFile && isVideoFile(file.path));
      if (sendable.length > 0) {
        matches.push({
          id: "builtin:hash",
          kind: "builtin",
          action: "tool",
          title: sendable.length === 1 ? "计算哈希（MD5 / SHA1 / SHA256）" : `计算 ${sendable.length} 个文件的哈希`,
          subtitle: "文件哈希校验 · 粘贴校验值自动比对",
          score: 1_050,
          payload: `hash|${JSON.stringify(sendable)}`,
          iconUrl: toolIconUrl('<path d="M10 3 8 21M16 3l-2 18M4 8.5h16M3.5 15.5h16"/>'),
        });
        const images = sendable.filter(isProcessableImage);
        if (images.length > 0) {
          matches.push({
            id: "builtin:image-compress",
            kind: "builtin",
            action: "tool",
            title: images.length === 1 ? "压缩 / 缩放图片" : `压缩 / 缩放 ${images.length} 张图片`,
            subtitle: "JPG / PNG / WebP / AVIF，原图不动，结果存到旁边",
            score: 1_240,
            payload: `image-compress|${JSON.stringify(images)}`,
            iconUrl: toolIconUrl('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>'),
          });
        }
      }
      if (videoFile) {
        matches.push({
          id: "builtin:video-editor",
          kind: "builtin",
          action: "video-editor",
          title: "用视频工具箱打开",
          subtitle: "剪切 · 裁剪 · 打码 · 调速 · 导出 MP4 / GIF / MP3",
          score: 1_270,
          payload: videoFile.path,
          iconUrl: VIDEO_EDITOR_ICON_URL,
        });
      }
      const pluginFileMatches = searchCommands(commands, input, 30);
      const fileMatches = rankSearchMatches(
        mergeMatches([matches, pluginFileMatches], 200),
        (id) => usage.boost(id),
        36,
      );
      rememberMatches(fileMatches);
      return serializeMatches(fileMatches);
    }
    const pinnedPaths = new Set(
      pinnedAppPaths(settingsStore.get().pinnedMatches).map((item) => item.toLowerCase()),
    );
    const pinnedIds = new Set(settingsStore.get().pinnedMatches.map((item) => item.id));
    // searchApps already flags + boosts pinned apps so they survive its slice.
    let stageStarted = Date.now();
    const stages: string[] = [];
    const stage = (name: string): void => {
      const now = Date.now();
      stages.push(`${name}=${now - stageStarted}`);
      stageStarted = now;
    };
    const pluginMatches = searchCommands(commands, input, 30);
    stage("plugins");
    const appMatches =
      input.type === "text"
        ? searchApps(applications, input.data, { limit: 60, pinnedPaths })
        : [];
    stage("apps");
    const tools = await toolMatches(input, currency);
    stage("tools");
    const builtins = builtinMatches(input);
    if (input.type === "text") builtins.push(...phraseMatches(input.data));
    if (input.type === "text") {
      const web = matchWebShortcut(settingsStore.get().webShortcuts, input.data);
      if (web) {
        builtins.push({
          id: `web:${web.shortcut.id}`,
          kind: "builtin",
          action: "web-open",
          title: web.terms ? `在${web.shortcut.title}搜索「${web.terms}」` : `打开${web.shortcut.title}`,
          subtitle: `网页快开 · ${web.url}`,
          score: 1_800,
          payload: web.url,
          iconUrl: WEB_ICON_URL,
        });
      }
    }
    stage("builtins");
    // A built-in system command (for example 资源监视器) supersedes an indexed
    // Start Menu app of the same name or a known alias (文件资源管理器 for
    // 资源管理器), so the tool is listed once, with the built-in icon and
    // launcher. An alias app matched by a query the command itself misses (for
    // example pinyin initials) is replaced by the command.
    const systemTitles = new Set<string>();
    const shownSystemIds = new Set<string>();
    for (const match of builtins) {
      if (match.action !== "system") continue;
      shownSystemIds.add(match.payload ?? "");
      systemTitles.add(match.title.trim().toLowerCase());
      const definition = SYSTEM_COMMANDS.find((command) => command.id === match.payload);
      for (const alias of definition?.aliases ?? []) systemTitles.add(alias.toLowerCase());
    }
    const visibleApps: AppMatch[] = [];
    for (const match of appMatches) {
      if (systemTitles.has(match.title.trim().toLowerCase())) continue;
      const command = systemCommandForAlias(match.title);
      if (command) {
        if (!shownSystemIds.has(command.id)) {
          shownSystemIds.add(command.id);
          builtins.push(systemMatch(command, match.score));
        }
        continue;
      }
      visibleApps.push(match);
    }
    const aliasHits = input.type === "text" ? aliasMatches(input.data) : [];
    const aliasIds = new Set(aliasHits.map((match) => match.id));
    const merged = mergeMatches(
      [
        aliasHits,
        ...[tools, builtins, pluginMatches, visibleApps].map((group) =>
          (group as SearchMatch[]).filter((match) => !aliasIds.has(match.id)),
        ),
      ],
      200,
    );
    // Uniformly flag any pinned id and apply a modest boost. Apps already carry
    // the flag + boost from searchApps, so skip them to keep a single +250.
    const scored = merged.map((match) => {
      const pinnedBoost = pinnedIds.has(match.id) && !match.pinned ? 250 : 0;
      const pinned = match.pinned || pinnedIds.has(match.id);
      const score = match.score + pinnedBoost;
      return pinnedBoost || score !== match.score ? { ...match, pinned, score } : match;
    });
    const matches = rankSearchMatches(scored, (id) => usage.boost(id), 36);
    rememberMatches(matches);
    const serialized = await serializeMatches(matches);
    stage("icons");
    const totalMs = Date.now() - searchStarted;
    if (totalMs > SLOW_SEARCH_LOG_MS) {
      diagLog(
        "search",
        `slow search ${totalMs} ms (len=${input.type === "text" ? input.data.length : input.type}` +
          ` ${stages.join(" ")} apps=${applications.length}` +
          ` results=${matches.length}${applicationsRebuild ? " rebuilding" : ""})`,
      );
    }
    return serialized;
  });

  // Renderer timing reports contain only stage names, durations and counts.
  // Keep them in search.log beside main-process stalls and slow searches so a
  // user report can distinguish an IPC wait from renderer DOM/paint work.
  ipcMain.on("launcher:search-diagnostic", (event, raw: unknown) => {
    if (!launcher || event.sender !== launcher.webContents) return;
    const message = rendererSearchDiagnostic(raw);
    if (message) diagLog("search", message);
  });

  ipcMain.handle("launcher:execute", async (_event, id: string) => {
    const match = lastMatches.get(id);
    if (!match) throw new Error("搜索结果已过期，请重试");
    return runMatch(match);
  });

  // Runs a result from the launcher or from a bound global hotkey (in which
  // case the launcher is not visible and the return value is only logged).
  async function runMatch(match: SearchMatch): Promise<unknown> {
    const result = await executeMatch(match);
    // Search and preview never call this path. Persist only after the action has
    // completed successfully, and key solely by the stable result id.
    if (shouldRecordUsage(match, result)) usage.record(match.id);
    return result;
  }

  async function executeMatch(match: SearchMatch): Promise<unknown> {
    if (match.kind === "file" || match.kind === "app") {
      if (isStaleTarget(match.path)) {
        return { removed: match.id, message: pruneStaleMatch(match) };
      }
      if (match.kind === "app" && isShellAppPath(match.path)) {
        openShellApp(match.path);
        launcher?.hide();
        return true;
      }
      const error = await shell.openPath(match.path);
      if (error) {
        refreshAfterOpenFailure();
        throw new Error(`无法打开「${match.title}」：${error}。索引已刷新，请重新搜索。`);
      }
      launcher?.hide();
      return true;
    }
    if (match.kind === "builtin") {
      if (match.action === "info" || match.action === "file-indexing") {
        return true;
      }
      if (match.action === "copy") {
        // Same retrying write as the clipboard history: remote control tools
        // (Sunlogin) can hold the clipboard open for a moment, and a plain
        // writeText would lose the address silently.
        const written = await clipboardHistory.writeText(match.payload ?? "");
        if (!written.ok) {
          if (Notification.isSupported()) {
            new Notification({ title: "Dockwisp 复制", body: written.message ?? "复制失败" }).show();
          }
          return { ok: false, message: written.message };
        }
        launcher?.hide();
        return true;
      }
      if (match.action === "file-search") {
        return { action: "file-search", query: match.payload ?? "" };
      }
      if (match.action === "window-search") {
        return { action: "window-search", query: "" };
      }
      if (match.action === "topmost-search") {
        return { action: "topmost-search", query: "" };
      }
      if (match.action === "clipboard-history") {
        return { action: "clipboard-history", query: "" };
      }
      if (match.action === "clipboard-paste") {
        launcher?.hide();
        const result = await clipboardHistory.paste(match.payload ?? "", previousForeground);
        if (!result.ok && Notification.isSupported()) {
          new Notification({ title: "Dockwisp 剪贴板", body: result.message ?? "粘贴失败" }).show();
        }
        return { ok: result.ok, hide: true };
      }
      if (match.action === "clipboard-candidate") {
        let parsed: { type?: ClipboardCandidateType; value?: string } = {};
        try {
          parsed = JSON.parse(match.payload ?? "{}");
        } catch {
          // Malformed payload: treated as unknown below.
        }
        const value = String(parsed.value ?? "");
        if (parsed.type === "json-format") {
          const written = await clipboardHistory.writeText(value);
          if (!written.ok) return { ok: false, message: written.message ?? "复制失败" };
          launcher?.hide();
          return { ok: true, message: "已复制格式化后的 JSON" };
        }
        if (parsed.type === "url-open") {
          if (!/^https?:\/\//i.test(value)) throw new Error("只能打开 http/https 链接");
          await shell.openExternal(value);
          launcher?.hide();
          return true;
        }
        if (parsed.type === "url-qr") {
          launcher?.hide();
          openQrCode(value);
          return true;
        }
        if (parsed.type === "path-open") {
          const error = await shell.openPath(value);
          if (error) throw new Error(`无法打开：${error}`);
          launcher?.hide();
          return true;
        }
        if (parsed.type === "path-reveal") {
          shell.showItemInFolder(value);
          launcher?.hide();
          return true;
        }
        throw new Error("未知的剪贴板操作");
      }
      if (match.action === "port-kill") {
        // Two Enters on the same row: the first arms, the second ends it. The
        // state lives here so typing elsewhere cannot leave a kill armed.
        let payload: { pid?: number; port?: number; process?: string; blocked?: string } = {};
        try {
          payload = JSON.parse(match.payload ?? "{}");
        } catch {
          // Malformed payload: nothing to kill.
        }
        const pid = Number(payload.pid);
        if (!Number.isInteger(pid) || pid <= 0) {
          return { action: "port-kill", ok: false, message: "无效的进程 PID" };
        }
        const port = Number(payload.port) || 0;
        const step = killConfirmStep(
          pendingKill,
          { key: match.id, pid, process: String(payload.process ?? payload.blocked ?? "") },
          Date.now(),
        );
        if (step.step === "blocked") {
          pendingKill = null;
          return { action: "port-kill", ok: false, message: step.reason };
        }
        if (step.step === "armed") {
          pendingKill = step.ticket;
          return {
            action: "port-kill",
            ok: true,
            armed: true,
            pid,
            message: `再按一次 Enter 结束 ${payload.process || `PID ${pid}`}（端口 ${port}）`,
          };
        }
        pendingKill = null;
        const result = await killPortProcess(pid);
        return { action: "port-kill", ok: result.ok, message: result.message, port };
      }
      if (match.action === "ip-public") {
        const result = await lookupPublicIp();
        if (!result.ip) return { ok: false, message: result.error };
        const written = await clipboardHistory.writeText(result.ip);
        if (!written.ok) return { ok: false, message: written.message ?? "复制失败" };
        // Keep the launcher open so the address stays visible.
        return { ok: true, message: `外网 IP ${result.ip} 已复制` };
      }
      if (match.action === "phrase-paste") {
        const ok = await pastePhrase(match.payload ?? "");
        return { ok, hide: true };
      }
      if (match.action === "web-open") {
        const url = match.payload ?? "";
        if (!/^https?:\/\//i.test(url)) throw new Error("只能打开 http/https 链接");
        await shell.openExternal(url);
        launcher?.hide();
        return true;
      }
      if (match.action === "screenshot") {
        launcher?.hide();
        void screenshotController.open(true);
        return { ok: true, hide: true };
      }
      if (match.action === "record") {
        launcher?.hide();
        screenshotController.openForRecord();
        return { ok: true, hide: true };
      }
      if (match.action === "hosts") {
        launcher?.hide();
        hostsController.open();
        return { ok: true, hide: true };
      }
      if (match.action === "diff") {
        launcher?.hide();
        diffController.open();
        return { ok: true, hide: true };
      }
      if (match.action === "tool") {
        launcher?.hide();
        const raw = match.payload ?? "";
        const bar = raw.indexOf("|");
        const opened = bar > 0 ? openTool(raw.slice(0, bar), raw.slice(bar + 1)) : openTool(raw);
        if (!opened) return { ok: false, message: "未知工具" };
        return { ok: true, hide: true };
      }
      if (match.action === "convert-to") {
        let files: string[] = [];
        let target = "";
        let needsDownload = false;
        try {
          const parsed = JSON.parse(match.payload ?? "{}") as {
            files?: unknown;
            target?: unknown;
            needsDownload?: unknown;
          };
          if (Array.isArray(parsed.files)) {
            files = parsed.files.filter((item): item is string => typeof item === "string");
          }
          if (typeof parsed.target === "string") target = parsed.target;
          needsDownload = parsed.needsDownload === true;
        } catch {
          // Malformed payload: nothing to convert.
        }
        if (files.length === 0 || !target) {
          return { action: "convert-done", ok: false, message: "转换参数无效" };
        }
        // Targets that need an optional download are handled in the convert
        // window, which owns the download confirmation + progress UI.
        if (needsDownload) {
          launcher?.hide();
          convertController.open(files, { target });
          return { ok: true, hide: true };
        }
        // Run in-process; the renderer shows a per-row progress state while the
        // (possibly slow) conversion runs, then a toast + open actions.
        const result = await convertController.convertNow(files, target);
        for (const output of result.outputs ?? []) convertedOutputs.add(path.resolve(output).toLowerCase());
        // Office target became unavailable between listing and now: hand off to
        // the convert window, which owns the download confirmation + progress.
        if (!result.ok && result.needsDownload) {
          launcher?.hide();
          convertController.open(files, { target });
          return { action: "convert-done", ok: true, outputs: [], needsDownload: true };
        }
        return {
          action: "convert-done",
          ok: result.ok,
          outputs: result.outputs,
          message: result.message,
          needsDownload: false,
        };
      }
      if (match.action === "convert") {
        launcher?.hide();
        let files: string[] = [];
        try {
          const parsed = JSON.parse(match.payload ?? "[]") as unknown;
          if (Array.isArray(parsed)) files = parsed.filter((item): item is string => typeof item === "string");
        } catch {
          // Text-triggered entry carries no files.
        }
        convertController.open(files);
        return { ok: true, hide: true };
      }
      if (match.action === "lan-transfer") {
        launcher?.hide();
        let files: string[] = [];
        try {
          const parsed = JSON.parse(match.payload || "[]") as unknown;
          if (Array.isArray(parsed)) files = parsed.filter((item): item is string => typeof item === "string");
        } catch {
          // Keyword-triggered entry carries no files.
        }
        lanTransfer.open(files);
        return { ok: true, hide: true };
      }
      if (match.action === "video-editor") {
        launcher?.hide();
        videoEditor.open(match.payload || undefined);
        return { ok: true, hide: true };
      }
      if (match.action === "focus-window") {
        launcher?.hide();
        await new Promise((resolve) => setTimeout(resolve, 80));
        try {
          const focused = await helper.focusWindow(BigInt(match.payload ?? "0"));
          return focused
            ? true
            : { ok: false, message: "窗口可能已关闭或系统拒绝切换" };
        } catch (error) {
          return {
            ok: false,
            message: error instanceof Error ? error.message : "窗口可能已关闭或系统拒绝切换",
          };
        }
      }
      if (match.action === "toggle-topmost") {
        // The launcher stays open; the renderer shows the message and re-searches.
        return toggleWindowTopmost(match.payload);
      }
      if (match.action === "system") {
        return runSystemCommand(match.payload ?? "");
      }
      if (match.action === "settings" || match.action === "plugins") {
        if (launcher && !launcher.isVisible()) summonLauncher();
        launcher?.webContents.send("launcher:open-settings", match.action);
        return true;
      }
      if (match.action === "translate-window") {
        launcher?.hide();
        translateWindow.open(match.payload ?? "");
        return { ok: true, hide: true };
      }
      const text = match.payload || clipboard.readText();
      launcher?.hide();
      await translation.translateManual(text);
      return true;
    }
    pluginHost.open(
      match.pluginId,
      match.featureCode,
      match.commandType,
      match.payload,
      match.mainHide,
    );
    launcher?.hide();
    return true;
  }

  // Resolve a .lnk to its target so reveal/copy/run-as-admin act on the real
  // file; non-shortcuts (and unreadable shortcuts) use the path as-is.
  const resolveTarget = (filePath: string): string => {
    if (path.extname(filePath).toLowerCase() !== ".lnk") return filePath;
    try {
      const target = shell.readShortcutLink(filePath).target;
      return target || filePath;
    } catch {
      return filePath;
    }
  };

  ipcMain.handle(
    "launcher:item-action",
    async (
      _event,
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
    ): Promise<{ ok: boolean; message?: string; hide?: boolean; removed?: string; refresh?: boolean }> => {
      const match = lastMatches.get(id);
      if (match && match.kind === "builtin" && match.action === "clipboard-paste") {
        const entryId = match.payload ?? "";
        if (action === "clipboard-copy") {
          const result = await clipboardHistory.copy(entryId);
          return result.ok ? { ok: true, message: "已复制到剪贴板" } : result;
        }
        if (action === "clipboard-delete") {
          await clipboardHistory.remove(entryId);
          return { ok: true, removed: match.id, message: "已删除" };
        }
        if (action === "clipboard-clear") {
          if (!(await confirmClearClipboard())) return { ok: false };
          return { ok: true, refresh: true, message: "剪贴板历史已清空" };
        }
        return { ok: false, message: "未知操作" };
      }
      // Window rows (window switch / topmost mode) only support toggling topmost.
      if (
        match &&
        match.kind === "builtin" &&
        (match.action === "focus-window" || match.action === "toggle-topmost")
      ) {
        if (action !== "toggle-topmost") return { ok: false, message: "未知操作" };
        return toggleWindowTopmost(match.payload);
      }
      if (!match || (match.kind !== "app" && match.kind !== "file")) {
        return { ok: false, message: "仅支持应用或文件" };
      }
      const original = match.path;
      if (action !== "copy-name" && action !== "copy-path" && isStaleTarget(original)) {
        return { ok: false, removed: match.id, message: pruneStaleMatch(match) };
      }
      if (isShellAppPath(original)) {
        if (action === "open") {
          openShellApp(original);
          return { ok: true, hide: true };
        }
        if (action === "copy-name") {
          clipboard.writeText(match.title);
          return { ok: true, message: "已复制名称" };
        }
        if (action === "copy-path") {
          clipboard.writeText(original);
          return { ok: true, message: "已复制路径" };
        }
        return { ok: false, message: "系统应用不支持此操作" };
      }
      const resolved = resolveTarget(original);
      try {
        if (action === "preview") {
          if (match.kind !== "file") {
            return { ok: false, message: "仅支持预览文件" };
          }
          const result = await previewController.open(original);
          if (!result.ok) return result;
          launcher?.hide();
          return { ok: true, hide: true };
        }
        if (action === "open") {
          const error = await shell.openPath(original);
          if (error) {
            refreshAfterOpenFailure();
            return {
              ok: false,
              message: `无法打开「${match.title}」：${error}。索引已刷新，请重新搜索。`,
            };
          }
          return { ok: true, hide: true };
        }
        if (action === "reveal") {
          shell.showItemInFolder(resolved);
          return { ok: true, hide: true };
        }
        if (action === "copy-path") {
          clipboard.writeText(resolved);
          return { ok: true, message: "已复制路径" };
        }
        if (action === "copy-name") {
          clipboard.writeText(path.basename(resolved));
          return { ok: true, message: "已复制文件名" };
        }
        if (action === "run-as-admin") {
          const extension = path.extname(original).toLowerCase();
          if (match.kind !== "app" || ![".exe", ".lnk", ".appref-ms"].includes(extension)) {
            return { ok: false, message: "仅支持以管理员身份运行应用" };
          }
          // Must not be spawned detached: a console-less (DETACHED_PROCESS)
          // PowerShell makes Start-Process -Verb RunAs silently do nothing.
          // The path goes through the environment to avoid quoting issues.
          const script =
            "[Console]::OutputEncoding=[Text.Encoding]::UTF8; " +
            "$ErrorActionPreference='Stop'; try { " +
            "Start-Process -FilePath $env:DW_RUNAS_TARGET -Verb RunAs; exit 0 } " +
            "catch { if ($_.Exception.InnerException.NativeErrorCode -eq 1223 -or " +
            "$_.Exception.NativeErrorCode -eq 1223) { exit 1223 }; " +
            "[Console]::Error.Write($_.Exception.Message); exit 1 }";
          const result = await new Promise<{ code: number | null; stderr: string }>((resolve) => {
            const child = spawn("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
              windowsHide: true,
              env: { ...process.env, DW_RUNAS_TARGET: original },
            });
            let stderr = "";
            child.stderr.on("data", (chunk) => {
              stderr += String(chunk);
            });
            child.on("error", (error) => resolve({ code: -1, stderr: error.message }));
            child.on("close", (code) => resolve({ code, stderr }));
          });
          if (result.code === 0) return { ok: true, hide: true };
          if (result.code === 1223) return { ok: false, message: "已取消管理员授权" };
          return {
            ok: false,
            message: `以管理员身份运行失败：${result.stderr.trim() || `退出码 ${result.code}`}`,
          };
        }
        return { ok: false, message: "未知操作" };
      } catch (error) {
        return { ok: false, message: error instanceof Error ? error.message : String(error) };
      }
    },
  );

  ipcMain.on("launcher:resize", (_event, height: unknown, widthValue: unknown) => {
    if (!launcher || launcher.isDestroyed()) return;
    const request = normalizeResizeRequest(height, widthValue, LAUNCHER_WIDTH);
    const { animate, ...next } = planLauncherResize(
      launcherGeometry,
      request,
      LAUNCHER_WIDTH,
      launcherWorkAreas(),
      cursorWorkArea(),
    );
    launcherGeometry = next;
    const target = next.layout;
    // Opening/closing the hub changes both width and height. Animate that one
    // transition so the compact search bar and the wide hub feel connected;
    // normal result-height changes stay immediate. A resize that arrives while
    // the animation runs (closing the hub re-runs the search) retargets it.
    const retarget = launcherBoundsAnimation !== null;
    stopLauncherAnimation();
    if (!animate && !retarget) {
      applyLauncherBounds(target);
      return;
    }
    const start = { ...launcherAppliedBounds };
    const started = Date.now();
    const duration = 190;
    launcherBoundsAnimation = setInterval(() => {
      if (!launcher || launcher.isDestroyed()) {
        stopLauncherAnimation();
        return;
      }
      const progress = Math.min(1, (Date.now() - started) / duration);
      applyLauncherBounds(launcherAnimationFrame(start, target, progress));
      if (progress >= 1) stopLauncherAnimation();
    }, 16);
  });

  ipcMain.handle("launcher:add-paths", async (_event, rawPaths: unknown) => {
    const inputs = Array.isArray(rawPaths)
      ? rawPaths.filter((item): item is string => typeof item === "string")
      : [];
    const result = addCustomItems(inputs, { applications: true, directories: false });
    return { added: result.added, skipped: result.skipped };
  });

  ipcMain.handle("launcher:pin-match", async (_event, id: unknown, pinned: unknown) => {
    const matchId = typeof id === "string" ? id : "";
    const current = settingsStore.get();
    const target = matchId ? lastMatches.get(matchId) : undefined;
    if (!target) {
      // Unknown id: just return the current home page unchanged.
      return homeMatches();
    }
    let nextPinned = current.pinnedMatches.slice();
    if (pinned === true) {
      const snapshot = toPinnedSnapshot(target);
      nextPinned = nextPinned.filter((item) => item.id !== snapshot.id);
      nextPinned.unshift(snapshot);
      if (nextPinned.length > 50) nextPinned = nextPinned.slice(0, 50);
    } else {
      nextPinned = nextPinned.filter((item) => item.id !== matchId);
    }
    settingsStore.update({ pinnedMatches: nextPinned });
    await refreshApplications();
    return homeMatches();
  });

  ipcMain.on("launcher:hide", () => launcher?.hide());
  // Alias / global hotkey for a search result (context menu) or edits from the
  // settings list. An empty alias and hotkey removes the binding.
  ipcMain.handle("launcher:set-binding", async (_event, rawId: unknown, rawAlias: unknown, rawHotkey: unknown) => {
    const id = typeof rawId === "string" ? rawId : "";
    const alias = typeof rawAlias === "string" ? rawAlias.trim() : "";
    const hotkey = typeof rawHotkey === "string" ? rawHotkey.trim() : "";
    const current = settingsStore.get();
    const existing = current.shortcutBindings.find((binding) => binding.id === id);
    const live = lastMatches.get(id);
    const target = live ? toPinnedSnapshot(live) : existing?.target;
    if (!target) return { ok: false, message: "搜索结果已过期，请重新搜索" };
    if (alias || hotkey) {
      const problem = bindingConflict(current.shortcutBindings, { id, alias, hotkey }, [
        { hotkey: current.hotkey, label: "呼出 Dockwisp" },
        { hotkey: current.screenshotHotkey, label: "截图" },
        { hotkey: current.topmostHotkey, label: "窗口置顶" },
        { hotkey: current.clipboardEnabled ? current.clipboardHotkey : "", label: "剪贴板历史" },
        { hotkey: current.superPanelHotkey, label: "超级面板" },
      ]);
      if (problem) return { ok: false, message: problem };
    }
    const next = settingsStore.update({
      shortcutBindings: upsertBinding(current.shortcutBindings, { id, alias, hotkey, target }),
    });
    await applyHotkeys(next, helper, helperReady);
    const failed = hotkey && failedBindingHotkeys.includes(hotkey);
    return {
      ok: true,
      bindings: next.shortcutBindings,
      message: failed
        ? `已保存，但快捷键 ${hotkey} 注册失败（可能被其他程序占用）`
        : alias || hotkey
          ? "已保存别名/快捷键"
          : "已移除别名/快捷键",
    };
  });
  // Files copied in Explorer land on the clipboard as CF_HDROP. Electron cannot
  // read that list through the normal clipboard API, and — crucially —
  // clipboard.availableFormats() does NOT report "FileNameW"/"text/uri-list"
  // for an Explorer copy (it returns Windows-specific format names like
  // "CF_HDROP" or nothing recognizable), so the old precheck returned [] and
  // nothing ever pasted. We now (1) try a single-file fast path via the
  // legacy CF_FILENAMEW buffer, then (2) always fall back to PowerShell's
  // FileDropList without pre-filtering. powershell.exe (5.1) runs STA by
  // default, which Get-Clipboard's FileDropList requires.
  ipcMain.handle("launcher:clipboard-files", async (): Promise<string[]> => {
    const fast = readClipboardFileNameW();
    if (fast.length > 0) return fast;
    return readClipboardFileDropList();
  });
  ipcMain.handle("launcher:copy-plain-text", async (event, rawText: unknown) => {
    if (!launcher || event.sender !== launcher.webContents) return { ok: false, message: "无效的复制请求" };
    const text = typeof rawText === "string" ? rawText : "";
    if (!text || text.length > 5_000_000) return { ok: false, message: "没有可复制的文本" };
    const result = await clipboardHistory.writeText(text);
    if (!result.ok && Notification.isSupported()) {
      new Notification({ title: "Dockwisp 复制", body: result.message ?? "复制失败" }).show();
    }
    return plainTextCopyFeedback(result);
  });

  // Open / reveal a converted output file from the launcher result toast. Only
  // paths produced by a launcher conversion are accepted.
  const isConvertedOutput = (event: Electron.IpcMainInvokeEvent, filePath: unknown): filePath is string =>
    !!launcher &&
    event.sender === launcher.webContents &&
    typeof filePath === "string" &&
    convertedOutputs.has(path.resolve(filePath).toLowerCase());
  ipcMain.handle("launcher:open-path", async (event, filePath: unknown) => {
    if (!isConvertedOutput(event, filePath)) return { ok: false };
    const error = await shell.openPath(filePath);
    if (!error) launcher?.hide();
    return error ? { ok: false, message: error } : { ok: true };
  });
  ipcMain.handle("launcher:reveal-path", (event, filePath: unknown) => {
    if (!isConvertedOutput(event, filePath)) return { ok: false };
    shell.showItemInFolder(filePath);
    launcher?.hide();
    return { ok: true };
  });
  ipcMain.handle("toggles:list", () => listQuickToggles());
  ipcMain.handle("toggles:set", async (_event, id: unknown, enabled: unknown) => {
    // UAC prompts and Explorer restarts take focus away; keep the hub open so the
    // user can see the result. The guard stays up briefly after the call because a
    // restarted Explorer can grab the foreground a moment later.
    launcherDialogDepth += 1;
    try {
      return { ok: true, state: await setQuickToggle(id, enabled) };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    } finally {
      if (launcher && !launcher.isDestroyed() && launcher.isVisible()) {
        launcher.focus();
        focusLauncher();
      }
      setTimeout(() => {
        launcherDialogDepth -= 1;
      }, 2_000);
    }
  });
  ipcMain.handle("launcher:reset-position", () => {
    settingsStore.update({ launcherPosition: null });
    if (launcher && !launcher.isDestroyed()) {
      stopLauncherAnimation();
      launcherGeometry = planLauncherReset(
        launcherGeometry,
        LAUNCHER_WIDTH,
        launcherWorkAreas(),
        cursorWorkArea(),
      );
      applyLauncherBounds(launcherGeometry.layout);
    }
    return { ok: true };
  });
  ipcMain.handle("settings:get", () => ({    ...settingsStore.get(),
    appVersion: app.getVersion(),
    registeredHotkey,
    registeredScreenshotHotkey,
    registeredTopmostHotkey,
    registeredClipboardHotkey,
    registeredSuperPanelHotkey,
    failedBindingHotkeys,
    pluginErrors: registry.getErrors(),
    inputHelperReady: helperReady,
    translationDiagnostics: translation.getDiagnostics(),
  }));
  ipcMain.handle("settings:update", async (_event, rawPatch: Partial<AppSettings> & { resetWebShortcuts?: boolean }) => {
    const previous = settingsStore.get();
    const { resetWebShortcuts, ...patch } = rawPatch ?? {};
    if (resetWebShortcuts) patch.webShortcuts = DEFAULT_WEB_SHORTCUTS.map((item) => ({ ...item }));
    // Refuse a hotkey that another global hotkey already uses; nothing is saved.
    const previousSlots = appHotkeySlots(previous);
    const draftSlots = appHotkeySlots({ ...previous, ...patch });
    const hotkeyConflict = hotkeyConflictMessage(draftSlots, changedHotkeySlots(previousSlots, draftSlots));
    if (hotkeyConflict) {
      return {
        ...previous,
        registeredHotkey,
        registeredScreenshotHotkey,
        registeredTopmostHotkey,
        registeredClipboardHotkey,
        registeredSuperPanelHotkey,
        failedBindingHotkeys,
        hotkeyConflict,
      };
    }
    const next = settingsStore.update(patch);
    if (
      previous.hotkey !== next.hotkey ||
      previous.screenshotHotkey !== next.screenshotHotkey ||
      previous.topmostHotkey !== next.topmostHotkey ||
      previous.clipboardHotkey !== next.clipboardHotkey ||
      previous.clipboardEnabled !== next.clipboardEnabled ||
      previous.superPanelHotkey !== next.superPanelHotkey ||
      JSON.stringify(previous.shortcutBindings) !== JSON.stringify(next.shortcutBindings)
    ) {
      await applyHotkeys(next, helper, helperReady);
    }
    if (previous.launchAtLogin !== next.launchAtLogin) applyLoginSetting(next);
    if (
      previous.rightLongPressSuperPanel !== next.rightLongPressSuperPanel ||
      previous.rightLongPressMs !== next.rightLongPressMs
    ) applyRightLongPress(next);
    if (previous.theme !== next.theme) {
      videoEditor.sendTheme();
      broadcastToolTheme();
    }
    return {
      ...next,
      registeredHotkey,
      registeredScreenshotHotkey,
      registeredTopmostHotkey,
      registeredClipboardHotkey,
      registeredSuperPanelHotkey,
      failedBindingHotkeys,
    };
  });
  const confirmClearClipboard = async (): Promise<boolean> => {
    const choice = await withLauncherDialog(() =>
      dialog.showMessageBox(launcher!, {
        type: "warning",
        title: "清空剪贴板历史",
        message: "确定清空全部剪贴板历史吗？",
        detail: "已保存的文本、文件路径和图片记录都会被删除，无法恢复。",
        buttons: ["清空", "取消"],
        defaultId: 1,
        cancelId: 1,
      }),
    );
    if (choice.response !== 0) return false;
    await clipboardHistory.clear();
    return true;
  };
  ipcMain.handle("clipboard:clear", () => confirmClearClipboard());
  ipcMain.handle("settings:pick-ffmpeg-path", async () => {
    const result = await withLauncherDialog(() => dialog.showOpenDialog(launcher!, {
      title: "选择 ffmpeg.exe",
      properties: ["openFile"],
      filters: [{ name: "ffmpeg", extensions: ["exe"] }],
    }));
    if (result.canceled || !result.filePaths[0]) return null;
    const chosen = result.filePaths[0];
    if (!(await verifyFfmpeg(chosen))) {
      await withLauncherDialog(() => dialog.showMessageBox(launcher!, {
        type: "warning",
        title: "无法使用",
        message: "所选文件不是可用的 ffmpeg",
        detail: chosen,
      }));
      return null;
    }
    return chosen;
  });
  ipcMain.handle("launcher:add-plugin-directory", async () => {
    const result = await withLauncherDialog(() => dialog.showOpenDialog(launcher!, {
      title: "选择包含 plugin.json 的插件目录",
      properties: ["openDirectory"],
    }));
    if (result.canceled || !result.filePaths[0]) return false;
    const directory = result.filePaths[0];
    const current = settingsStore.get();
    if (!current.pluginDirectories.includes(directory)) {
      settingsStore.update({
        pluginDirectories: [...current.pluginDirectories, directory],
      });
    }
    registry.addRoot(directory);
    return true;
  });
  ipcMain.handle("launcher:install-plugin-package", async () => {
    const result = await withLauncherDialog(() => dialog.showOpenDialog(launcher!, {
      title: "安装离线插件包",
      properties: ["openFile"],
      filters: [{ name: "离线插件包", extensions: ["upx", "upxs"] }],
    }));
    if (result.canceled || !result.filePaths[0]) return null;
    const installed = await packageInstaller.install(result.filePaths[0]);
    registry.reload();
    return installed;
  });
  ipcMain.handle("launcher:add-custom-item", async () => {
    const result = await withLauncherDialog(() => dialog.showOpenDialog(launcher!, {
      title: "添加本地应用",
      properties: ["openFile", "multiSelections"],
      filters: [
        { name: "应用程序", extensions: ["exe", "lnk", "url", "appref-ms"] },
      ],
    }));
    if (result.canceled) return { added: [], skipped: [] };
    const merged = addCustomItems(result.filePaths, {
      applications: true,
      directories: false,
    });
    return { added: merged.added, skipped: merged.skipped };
  });
  ipcMain.handle("launcher:add-custom-directory", async () => {
    const result = await withLauncherDialog(() => dialog.showOpenDialog(launcher!, {
      title: "添加索引目录",
      properties: ["openDirectory", "multiSelections"],
    }));
    if (result.canceled) return { added: [], skipped: [] };
    const merged = addCustomItems(result.filePaths, {
      applications: false,
      directories: true,
    });
    return { added: merged.added, skipped: merged.skipped };
  });
  ipcMain.handle("launcher:list-custom-items", () => currentCustomItems());
  ipcMain.handle("launcher:remove-custom-item", (_event, rawPath: unknown) => {
    if (typeof rawPath !== "string" || !rawPath.trim()) return currentCustomItems();
    const targetKey = customItemKey(rawPath);
    const current = settingsStore.get();
    const customLaunchItems = removeCustomItem(current.customLaunchItems, rawPath);
    const pinnedMatches = current.pinnedMatches.filter(
      (item) => !item.path || customItemKey(item.path) !== targetKey,
    );
    settingsStore.update({ customLaunchItems, pinnedMatches });
    refreshApplications();
    fileSearch.invalidate();
    return currentCustomItems();
  });
  ipcMain.handle("launcher:refresh", async () => {
    await refreshApplications();
    // A rebuild already running when the refresh arrived queues a fresh one.
    while (applicationsRebuild) await applicationsRebuild;
    fileSearch.invalidate();
    void currency.refresh();
    registry.reload();
    return { applications: applications.length, plugins: registry.list().length };
  });

  ipcMain.handle("usage:clear", () => {
    usage.clear();
    return true;
  });

  if (captureUiPath || captureSettingsPath) {
    if (launcher.webContents.isLoading()) {
      await new Promise<void>((resolve) =>
        launcher?.webContents.once("did-finish-load", () => resolve()),
      );
    }
    summonLauncher();
    await new Promise((resolve) => setTimeout(resolve, 180));
    if (captureUiPath) {
      writeFileSync(captureUiPath, (await launcher.webContents.capturePage()).toPNG());
    }
    if (captureSettingsPath) {
      launcher.webContents.send("launcher:open-settings");
      await new Promise((resolve) => setTimeout(resolve, 180));
      writeFileSync(captureSettingsPath, (await launcher.webContents.capturePage()).toPNG());
    }
    helper.stop();
    quitting = true;
    app.quit();
    return;
  }

  if (ocrSmokeTestPath) {
    try {
      const text = await recognizeImageFile(path.resolve(ocrSmokeTestPath));
      const iconUrl = await iconService?.load(process.execPath);
      if (typeof iconUrl !== "string" || !iconUrl.startsWith("data:image/png;base64,")) {
        throw new Error("OCR smoke icon extraction failed");
      }
      const compact = text.replace(/\s+/g, "").toLowerCase();
      if (!compact.includes("mymemory") || !compact.includes("你好") || !compact.includes("世界")) {
        throw new Error(`OCR smoke output was incomplete: ${text}`);
      }
      console.log(`DOCKWISP_OCR_SMOKE:${JSON.stringify({ text, icon: true })}`);
      helper.stop();
      quitting = true;
      app.quit();
    } catch (error) {
      console.error(error);
      helper.stop();
      quitting = true;
      app.exit(1);
    }
    return;
  }

  if (smokeTest) {
    if (launcher.webContents.isLoading()) {
      await new Promise<void>((resolve) =>
        launcher?.webContents.once("did-finish-load", () => resolve()),
      );
    }
    const renderer = await launcher.webContents.executeJavaScript(
      "({ query: Boolean(document.querySelector('#query')), settings: Boolean(document.querySelector('#settings')) })",
      true,
    );
    const smokeIconUrl = await iconService?.load(process.execPath);
    const iconOk = typeof smokeIconUrl === "string" && smokeIconUrl.startsWith("data:image/png;base64,");
    // 逐页点击侧栏打开 12 个设置分类页，收集每个页面的脚本/预加载/渲染进程错误。
    const settingsPageOrder = [
      "general", "hotkeys", "translation", "clipboard", "record", "content",
      "phrases", "web", "bindings", "plugins", "toggles", "about",
    ];
    const settingsPageErrors = new Map<string, string[]>();
    let currentSettingsPage = "general";
    const recordSettingsError = (message: string): void => {
      const list = settingsPageErrors.get(currentSettingsPage) ?? [];
      list.push(message);
      settingsPageErrors.set(currentSettingsPage, list);
    };
    const contents = launcher.webContents;
    contents.on("console-message", (details) => {
      if (details.level !== "error") return;
      const source = details.sourceId
        ? `${path.basename(details.sourceId.split(/[?#]/, 1)[0])}:${details.lineNumber}`
        : "";
      recordSettingsError(`${source ? `${source} ` : ""}${details.message}`);
    });
    contents.on("preload-error", (_event, preloadPath, error) => {
      recordSettingsError(`preload ${path.basename(preloadPath)}: ${error.message}`);
    });
    contents.on("render-process-gone", (_event, details) => {
      recordSettingsError(`renderer gone: ${details.reason} exitCode=${details.exitCode}`);
    });
    await contents.executeJavaScript('openSettings("settings")', true).catch((error: unknown) => {
      recordSettingsError(error instanceof Error ? error.message : String(error));
    });
    await new Promise((resolve) => setTimeout(resolve, 220));
    const settingsPages: { page: string; navOk: boolean; contentOk: boolean; errors: string[] }[] = [];
    for (const page of settingsPageOrder) {
      currentSettingsPage = page;
      let navOk = false;
      let contentOk = false;
      try {
        const result = await contents.executeJavaScript(
          `(async () => {
            const page = ${JSON.stringify(page)};
            const button = document.querySelector('.nav-item[data-page="' + page + '"]');
            if (!button) return { navOk: false, contentOk: false };
            button.click();
            await new Promise((resolve) => setTimeout(resolve, 180));
            const sections = [...document.querySelectorAll("[data-settings-page]")];
            const visible = sections.filter((section) => !section.hidden);
            const active = [...document.querySelectorAll(".nav-item[data-page]")].filter((item) => item.classList.contains("is-active"));
            const current = sections.find((section) => section.dataset.settingsPage === page);
            return {
              navOk: !document.querySelector("#settings").hidden &&
                visible.length === 1 && visible[0] === current &&
                active.length === 1 && active[0] === button &&
                button.getAttribute("aria-current") === "page",
              contentOk: Boolean(current && current.querySelector(".setting-row, .list-card, .plugin-grid, .quick-toggle-sections")),
            };
          })()`,
          true,
        );
        navOk = Boolean(result && result.navOk);
        contentOk = Boolean(result && result.contentOk);
      } catch (error) {
        recordSettingsError(error instanceof Error ? error.message : String(error));
      }
      await new Promise((resolve) => setTimeout(resolve, 60));
      settingsPages.push({
        page,
        navOk,
        contentOk,
        errors: [...(settingsPageErrors.get(page) ?? [])],
      });
    }
    const toolPages = await smokeToolPages();
    const iconEventOk =
      typeof smokeIconUrl === "string" && smokeIconUrl
        ? await (async () => {
            try {
              await contents.executeJavaScript(
                `(() => {
                  matches = [{ id: "smoke-icon-row", kind: "app", title: "Smoke", subtitle: "", score: 1 }];
                  selected = 0;
                  showResults();
                  return true;
                })()`,
                true,
              );
              contents.send("launcher:icons-updated", { "smoke-icon-row": smokeIconUrl });
              for (let attempt = 0; attempt < 40; attempt += 1) {
                await new Promise((resolve) => setTimeout(resolve, 25));
                const updated = await contents.executeJavaScript(
                  `(() => {
                    const image = document.querySelector("#results li.result img");
                    return Boolean(image && image.getAttribute("src") === ${JSON.stringify(smokeIconUrl)});
                  })()`,
                  true,
                );
                if (updated) return true;
              }
              return false;
            } catch {
              return false;
            }
          })()
        : false;
    const failedPages = toolPages.filter((page) => page.errors.length > 0);
    const failedSettingsPages = settingsPages.filter(
      (page) => page.errors.length > 0 || !page.navOk || !page.contentOk,
    );
    console.log(
      `DOCKWISP_SMOKE:${JSON.stringify({
        applications: applications.length,
        plugins: registry.list().length,
        commands: commands.length,
        renderer,
        helper: helperReady,
        icon: iconOk,
        iconEvent: iconEventOk,
        settingsPages,
        toolPages,
      })}`,
    );
    helper.stop();
    quitting = true;
    if (failedSettingsPages.length > 0) {
      console.error(
        `DOCKWISP_SMOKE: settings pages failed: ${failedSettingsPages.map((page) => page.page).join(", ")}`,
      );
    }
    if (failedPages.length > 0) {
      console.error(`DOCKWISP_SMOKE: tool pages failed: ${failedPages.map((page) => page.page).join(", ")}`);
    }
    if (!iconOk) console.error("DOCKWISP_SMOKE: icon extraction failed");
    if (!iconEventOk) console.error("DOCKWISP_SMOKE: renderer icon update failed");
    if (failedSettingsPages.length > 0 || failedPages.length > 0 || !iconOk || !iconEventOk) {
      app.exit(1);
      return;
    }
    app.quit();
    return;
  }

  applyLoginSetting(settingsStore.get());
  await applyHotkeys(settingsStore.get(), helper, helperReady);
  await createTray();
  if (devMode) summonLauncher();

  app.on("second-instance", () => summonLauncher());
  app.on("activate", () => summonLauncher());
  app.on("before-quit", () => {
    quitting = true;
    stopLauncherAnimation();
    iconService?.dispose();
    usage.flush();
    videoEditor.preserveRecordingOnQuit();
    eyedropper.dispose();
    helper.stop();
    clipboardHistory.flushSync();
    tools.flushSync();
    void lanTransfer.dispose();
    globalShortcut.unregisterAll();
  });
});

app.on("window-all-closed", () => {
  // The tray and global shortcut keep the application available.
});
