import type { PinnedMatch } from "./types";

/** An alias and/or global hotkey bound to a launcher result. */
export interface ShortcutBinding {
  /** Id of the bound match (same as the pinned snapshot id). */
  id: string;
  alias: string;
  hotkey: string;
  target: PinnedMatch;
}

export const SHORTCUT_BINDING_LIMIT = 200;

/** Canonical accelerator form for comparison: "ctrl+alt+k". */
export function acceleratorKey(hotkey: string): string {
  return hotkey
    .split("+")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean)
    .map((part) =>
      part === "control" || part === "commandorcontrol" || part === "cmdorctrl" ? "ctrl" : part,
    )
    .sort((left, right) => {
      const order = (part: string): number =>
        ["ctrl", "alt", "shift", "super", "meta"].indexOf(part) === -1
          ? 10
          : ["ctrl", "alt", "shift", "super", "meta"].indexOf(part);
      return order(left) - order(right) || left.localeCompare(right);
    })
    .join("+");
}

const MODIFIERS = new Set(["ctrl", "alt", "shift", "super", "meta"]);

/**
 * A global hotkey needs at least one modifier plus one key, or it would
 * swallow plain typing everywhere. Function keys F1–F24 may stand alone.
 */
export function isUsableHotkey(hotkey: string): boolean {
  const parts = acceleratorKey(hotkey).split("+").filter(Boolean);
  const keys = parts.filter((part) => !MODIFIERS.has(part));
  if (keys.length !== 1) return false;
  if (parts.length === 1) return /^f([1-9]|1\d|2[0-4])$/.test(keys[0]);
  return true;
}

export interface AliasHit {
  binding: ShortcutBinding;
  score: number;
}

/** Exact alias first (it beats every other result), then alias prefixes. */
export function matchAliases(bindings: ShortcutBinding[], query: string): AliasHit[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const hits: AliasHit[] = [];
  for (const binding of bindings) {
    const alias = binding.alias.toLowerCase();
    if (!alias) continue;
    if (alias === needle) hits.push({ binding, score: 2_600 });
    else if (needle.length >= 2 && alias.startsWith(needle)) hits.push({ binding, score: 1_450 });
  }
  return hits.sort((left, right) => right.score - left.score);
}

/**
 * Why `draft` cannot be saved, or "" when it can. `reserved` lists the app's
 * own hotkeys (launcher, screenshot…).
 */
export function bindingConflict(
  bindings: ShortcutBinding[],
  draft: { id: string; alias: string; hotkey: string },
  reserved: Array<{ hotkey: string; label: string }> = [],
): string {
  const alias = draft.alias.trim().toLowerCase();
  const hotkey = draft.hotkey.trim();
  if (!alias && !hotkey) return "别名和快捷键至少填一个";
  if (/\s/.test(alias)) return "别名不能包含空格";
  if (hotkey && !isUsableHotkey(hotkey)) return "快捷键需要包含 Ctrl/Alt/Shift/Win 之一加一个按键（F1–F24 可单独使用）";
  const key = hotkey ? acceleratorKey(hotkey) : "";
  for (const item of reserved) {
    if (key && item.hotkey && acceleratorKey(item.hotkey) === key) return `快捷键已用于「${item.label}」`;
  }
  for (const binding of bindings) {
    if (binding.id === draft.id) continue;
    const name = binding.target.title || binding.id;
    if (alias && binding.alias.toLowerCase() === alias) return `别名「${draft.alias.trim()}」已用于「${name}」`;
    if (key && binding.hotkey && acceleratorKey(binding.hotkey) === key) return `快捷键已用于「${name}」`;
  }
  return "";
}

/** Replace or add a binding; one with neither alias nor hotkey is removed. */
export function upsertBinding(bindings: ShortcutBinding[], next: ShortcutBinding): ShortcutBinding[] {
  const rest = bindings.filter((binding) => binding.id !== next.id);
  if (!next.alias.trim() && !next.hotkey.trim()) return rest;
  return [...rest, { ...next, alias: next.alias.trim(), hotkey: next.hotkey.trim() }].slice(
    -SHORTCUT_BINDING_LIMIT,
  );
}
