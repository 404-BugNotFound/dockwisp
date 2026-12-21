import { acceleratorKey } from "./shortcut-bindings";

/** One global hotkey the app registers: a built-in action or a result binding. */
export interface HotkeySlot {
  id: string;
  label: string;
  hotkey: string;
}

export interface HotkeyConflict {
  first: HotkeySlot;
  second: HotkeySlot;
}

/** The hotkey settings that take part in conflict checks. */
export interface HotkeySettings {
  hotkey: string;
  screenshotHotkey: string;
  topmostHotkey: string;
  clipboardEnabled: boolean;
  clipboardHotkey: string;
  plainTextPasteHotkey: string;
  superPanelHotkey: string;
  shortcutBindings: Array<{ id: string; hotkey: string; target: { title?: string } }>;
}

/** Every global hotkey the app registers for these settings. */
export function appHotkeySlots(settings: HotkeySettings): HotkeySlot[] {
  return [
    { id: "launcher", label: "呼出 Dockwisp", hotkey: settings.hotkey ?? "" },
    { id: "screenshot", label: "截图", hotkey: settings.screenshotHotkey ?? "" },
    { id: "topmost", label: "窗口置顶", hotkey: settings.topmostHotkey ?? "" },
    {
      id: "clipboard",
      label: "剪贴板历史",
      hotkey: settings.clipboardEnabled === false ? "" : (settings.clipboardHotkey ?? ""),
    },
    { id: "plainText", label: "粘贴为纯文本", hotkey: settings.plainTextPasteHotkey ?? "" },
    { id: "superPanel", label: "超级面板", hotkey: settings.superPanelHotkey ?? "" },
    ...(settings.shortcutBindings ?? []).map((binding) => ({
      id: `binding:${binding.id}`,
      label: binding.target?.title || binding.id,
      hotkey: binding.hotkey ?? "",
    })),
  ];
}

/** Ids of slots whose hotkey differs between two lists. */
export function changedHotkeySlots(previous: HotkeySlot[], next: HotkeySlot[]): string[] {
  const before = new Map(previous.map((slot) => [slot.id, acceleratorKey(slot.hotkey)]));
  return next.filter((slot) => before.get(slot.id) !== acceleratorKey(slot.hotkey)).map((slot) => slot.id);
}

/** Every pair of slots whose non-empty hotkeys are the same combination. */
export function findHotkeyConflicts(slots: HotkeySlot[]): HotkeyConflict[] {
  const conflicts: HotkeyConflict[] = [];
  const seen = new Map<string, HotkeySlot[]>();
  for (const slot of slots) {
    if (!slot.hotkey.trim()) continue;
    const key = acceleratorKey(slot.hotkey);
    if (!key) continue;
    const earlier = seen.get(key) ?? [];
    for (const other of earlier) conflicts.push({ first: other, second: slot });
    earlier.push(slot);
    seen.set(key, earlier);
  }
  return conflicts;
}

/**
 * The message for the first conflict that involves one of `changedIds`
 * ("「截图」快捷键 Alt+V 与「剪贴板历史」冲突"), or "" when there is none.
 * Conflicts between slots that were not changed are left alone.
 */
export function hotkeyConflictMessage(slots: HotkeySlot[], changedIds: string[]): string {
  const changed = new Set(changedIds);
  for (const { first, second } of findHotkeyConflicts(slots)) {
    const mine = changed.has(second.id) ? second : changed.has(first.id) ? first : null;
    if (!mine) continue;
    const other = mine === first ? second : first;
    return `「${mine.label}」快捷键 ${mine.hotkey.trim()} 与「${other.label}」冲突`;
  }
  return "";
}
