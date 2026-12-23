import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { CommandType, PinnedMatch, SearchInput } from "../core/types";
import { normalizeQuickPhrases, type QuickPhrase } from "../core/quick-phrases";
import { DEFAULT_WEB_SHORTCUTS, normalizeWebShortcuts, type WebShortcut } from "../core/web-shortcuts";
import { SHORTCUT_BINDING_LIMIT, type ShortcutBinding } from "../core/shortcut-bindings";
import { normalizeColorFormatKey, type ColorFormatKey } from "../core/color-format";

export interface TranslationSettings {
  provider: "mymemory" | "libretranslate";
  endpoint: string;
  apiKey: string;
}

export type ThemePreference = "system" | "light" | "dark";

export type RecordQuality = "standard" | "high" | "ultra";

export interface AppSettings {
  hotkey: string;
  screenshotHotkey: string;
  /** Toggles always-on-top for the current foreground window. */
  topmostHotkey: string;
  launchAtLogin: boolean;
  longPressMs: number;
  translationEnabled: boolean;
  translation: TranslationSettings;
  processBlacklist: string[];
  pluginDirectories: string[];
  customLaunchItems: string[];
  pinnedMatches: PinnedMatch[];
  theme: ThemePreference;
  launcherPosition: { x: number; y: number } | null;
  windowDragEnabled: boolean;
  panelTransparency: number;
  /** Where files sent from a phone are saved; empty means Downloads\Dockwisp. */
  lanReceiveDirectory: string;
  /** Screen recording bitrate tier. */
  recordQuality: RecordQuality;
  /** ffmpeg.exe used by the video toolbox; empty means auto-detect. */
  ffmpegPath: string;
  /** Record clipboard history (text, files, images). */
  clipboardEnabled: boolean;
  /** Opens the clipboard history; empty disables the hotkey. */
  clipboardHotkey: string;
  /** Opens the super panel for the current selection; empty disables it. */
  superPanelHotkey: string;
  /** Holding the right mouse button opens the super panel (off by default). */
  rightLongPressSuperPanel: boolean;
  /** Long right-press threshold, persisted in milliseconds. */
  rightLongPressMs: number;
  /** Text snippets pasted by abbreviation or title. */
  quickPhrases: QuickPhrase[];
  /** "bd 关键词"-style web searches; unset in old files means the defaults. */
  webShortcuts: WebShortcut[];
  /** Aliases and global hotkeys bound to launcher results. */
  shortcutBindings: ShortcutBinding[];
  /** Format a single eyedropper click copies. */
  colorCopyFormat: ColorFormatKey;
}

export const DEFAULT_SETTINGS: AppSettings = {
  hotkey: "Alt+Space",
  screenshotHotkey: "Alt+Shift+S",
  topmostHotkey: "Ctrl+Alt+T",
  launchAtLogin: false,
  longPressMs: 550,
  translationEnabled: true,
  translation: {
    provider: "mymemory",
    endpoint: "https://api.mymemory.translated.net/get",
    apiKey: "",
  },
  processBlacklist: [],
  pluginDirectories: [],
  customLaunchItems: [],
  pinnedMatches: [],
  theme: "system",
  launcherPosition: null,
  windowDragEnabled: true,
  panelTransparency: 12,
  lanReceiveDirectory: "",
  recordQuality: "high",
  ffmpegPath: "",
  clipboardEnabled: true,
  clipboardHotkey: "Alt+V",
  superPanelHotkey: "Ctrl+Alt+Space",
  rightLongPressSuperPanel: false,
  rightLongPressMs: 2_000,
  quickPhrases: [],
  webShortcuts: DEFAULT_WEB_SHORTCUTS,
  shortcutBindings: [],
  colorCopyFormat: "hex",
};

const THEME_VALUES = new Set<ThemePreference>(["system", "light", "dark"]);
const RECORD_QUALITY_VALUES = new Set<RecordQuality>(["standard", "high", "ultra"]);

const PINNED_KINDS = new Set<PinnedMatch["kind"]>(["app", "plugin", "builtin", "file"]);
const PINNED_LIMIT = 50;

function normalizePinnedMatch(value: unknown): PinnedMatch | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  if (typeof raw.id !== "string" || typeof raw.kind !== "string") return null;
  // Removed in 0.4.x: do not resurrect its old pinned row or shortcut binding.
  if (raw.id === "builtin:plain-text-paste") return null;
  if (!PINNED_KINDS.has(raw.kind as PinnedMatch["kind"])) return null;
  const match: PinnedMatch = {
    id: raw.id,
    kind: raw.kind as PinnedMatch["kind"],
    title: typeof raw.title === "string" ? raw.title : "",
    subtitle: typeof raw.subtitle === "string" ? raw.subtitle : "",
  };
  if (typeof raw.path === "string") match.path = raw.path;
  if (typeof raw.pluginId === "string") match.pluginId = raw.pluginId;
  if (typeof raw.featureCode === "string") match.featureCode = raw.featureCode;
  if (typeof raw.commandType === "string") match.commandType = raw.commandType as CommandType;
  if (typeof raw.iconPath === "string") match.iconPath = raw.iconPath;
  if (typeof raw.mainHide === "boolean") match.mainHide = raw.mainHide;
  if (typeof raw.action === "string") match.action = raw.action as PinnedMatch["action"];
  if (typeof raw.payload === "string") match.payload = raw.payload;
  else if (raw.payload && typeof raw.payload === "object") match.payload = raw.payload as SearchInput;
  return match;
}

function normalizePinnedMatches(value: unknown): PinnedMatch[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const result: PinnedMatch[] = [];
  for (const item of value) {
    const match = normalizePinnedMatch(item);
    if (!match || seen.has(match.id)) continue;
    seen.add(match.id);
    result.push(match);
    if (result.length >= PINNED_LIMIT) break;
  }
  return result;
}

const POSITION_LIMIT = 100_000;

function normalizeShortcutBindings(value: unknown): ShortcutBinding[] {
  if (!Array.isArray(value)) return [];
  const result: ShortcutBinding[] = [];
  const seen = new Set<string>();
  for (const item of value) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const target = normalizePinnedMatch(raw.target);
    if (!target || seen.has(target.id)) continue;
    const alias = typeof raw.alias === "string" ? raw.alias.trim().replace(/\s+/g, "") : "";
    const hotkey = typeof raw.hotkey === "string" ? raw.hotkey.trim() : "";
    if (!alias && !hotkey) continue;
    seen.add(target.id);
    result.push({ id: target.id, alias, hotkey, target });
    if (result.length >= SHORTCUT_BINDING_LIMIT) break;
  }
  return result;
}

/** Accept only a pair of finite, bounded integers; anything else becomes null. */
function normalizeLauncherPosition(value: unknown): { x: number; y: number } | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as { x?: unknown; y?: unknown };
  if (typeof raw.x !== "number" || typeof raw.y !== "number") return null;
  if (!Number.isFinite(raw.x) || !Number.isFinite(raw.y)) return null;
  if (Math.abs(raw.x) > POSITION_LIMIT || Math.abs(raw.y) > POSITION_LIMIT) return null;
  return { x: Math.round(raw.x), y: Math.round(raw.y) };
}

function normalizeSettings(value: Partial<AppSettings>): AppSettings {
  const translation = value.translation ?? DEFAULT_SETTINGS.translation;
  return {
    hotkey:
      typeof value.hotkey === "string" && value.hotkey.trim()
        ? value.hotkey.trim()
        : DEFAULT_SETTINGS.hotkey,
    screenshotHotkey:
      typeof value.screenshotHotkey === "string" && value.screenshotHotkey.trim()
        ? value.screenshotHotkey.trim()
        : DEFAULT_SETTINGS.screenshotHotkey,
    topmostHotkey:
      typeof value.topmostHotkey === "string" && value.topmostHotkey.trim()
        ? value.topmostHotkey.trim()
        : DEFAULT_SETTINGS.topmostHotkey,
    launchAtLogin: value.launchAtLogin === true,
    longPressMs:
      typeof value.longPressMs === "number"
        ? Math.min(3_000, Math.max(250, Math.round(value.longPressMs)))
        : DEFAULT_SETTINGS.longPressMs,
    translationEnabled: value.translationEnabled !== false,
    translation: {
      provider:
        translation.provider === "libretranslate" ? "libretranslate" : "mymemory",
      endpoint:
        typeof translation.endpoint === "string" && translation.endpoint.trim()
          ? translation.endpoint.trim()
          : DEFAULT_SETTINGS.translation.endpoint,
      apiKey: typeof translation.apiKey === "string" ? translation.apiKey.trim() : "",
    },
    processBlacklist: Array.isArray(value.processBlacklist)
      ? value.processBlacklist.filter((item): item is string => typeof item === "string")
      : [],
    pluginDirectories: Array.isArray(value.pluginDirectories)
      ? value.pluginDirectories.filter((item): item is string => typeof item === "string")
      : [],
    customLaunchItems: Array.isArray(value.customLaunchItems)
      ? value.customLaunchItems.filter((item): item is string => typeof item === "string")
      : [],
    pinnedMatches: normalizePinnedMatches(value.pinnedMatches),
    theme:
      typeof value.theme === "string" && THEME_VALUES.has(value.theme as ThemePreference)
        ? (value.theme as ThemePreference)
        : DEFAULT_SETTINGS.theme,
    launcherPosition: normalizeLauncherPosition(value.launcherPosition),
    windowDragEnabled: value.windowDragEnabled !== false,
    panelTransparency:
      typeof value.panelTransparency === "number" && Number.isFinite(value.panelTransparency)
        ? Math.min(40, Math.max(0, Math.round(value.panelTransparency)))
        : DEFAULT_SETTINGS.panelTransparency,
    lanReceiveDirectory:
      typeof value.lanReceiveDirectory === "string" ? value.lanReceiveDirectory.trim() : "",
    recordQuality:
      typeof value.recordQuality === "string" &&
      RECORD_QUALITY_VALUES.has(value.recordQuality as RecordQuality)
        ? (value.recordQuality as RecordQuality)
        : DEFAULT_SETTINGS.recordQuality,
    ffmpegPath: typeof value.ffmpegPath === "string" ? value.ffmpegPath.trim() : "",
    clipboardEnabled: value.clipboardEnabled !== false,
    clipboardHotkey:
      typeof value.clipboardHotkey === "string"
        ? value.clipboardHotkey.trim()
        : DEFAULT_SETTINGS.clipboardHotkey,
    superPanelHotkey:
      typeof value.superPanelHotkey === "string"
        ? value.superPanelHotkey.trim()
        : DEFAULT_SETTINGS.superPanelHotkey,
    rightLongPressSuperPanel: value.rightLongPressSuperPanel === true,
    rightLongPressMs:
      typeof value.rightLongPressMs === "number" && Number.isFinite(value.rightLongPressMs)
        ? Math.min(5_000, Math.max(1_000, Math.round(value.rightLongPressMs)))
        : DEFAULT_SETTINGS.rightLongPressMs,
    quickPhrases: normalizeQuickPhrases(value.quickPhrases),
    webShortcuts: normalizeWebShortcuts(value.webShortcuts),
    shortcutBindings: normalizeShortcutBindings(value.shortcutBindings),
    colorCopyFormat: normalizeColorFormatKey(value.colorCopyFormat),
  };
}

export class SettingsStore {
  readonly filePath: string;
  private value: AppSettings;

  constructor(userDataDirectory: string) {
    mkdirSync(userDataDirectory, { recursive: true });
    this.filePath = path.join(userDataDirectory, "settings.json");
    this.value = this.read();
  }

  get(): AppSettings {
    return structuredClone(this.value);
  }

  update(patch: Partial<AppSettings>): AppSettings {
    this.value = normalizeSettings({
      ...this.value,
      ...patch,
      translation: patch.translation
        ? { ...this.value.translation, ...patch.translation }
        : this.value.translation,
    });
    this.write();
    return this.get();
  }

  private read(): AppSettings {
    if (!existsSync(this.filePath)) return structuredClone(DEFAULT_SETTINGS);
    try {
      return normalizeSettings(JSON.parse(readFileSync(this.filePath, "utf8")));
    } catch {
      return structuredClone(DEFAULT_SETTINGS);
    }
  }

  private write(): void {
    const temporary = `${this.filePath}.tmp`;
    writeFileSync(temporary, `${JSON.stringify(this.value, null, 2)}\n`, "utf8");
    renameSync(temporary, this.filePath);
  }
}
