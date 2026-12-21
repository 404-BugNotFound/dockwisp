export interface RenameRules {
  find: string;
  replace: string;
  useRegex: boolean;
  caseSensitive: boolean;
  prefix: string;
  suffix: string;
  /** "" keeps the extension; otherwise the new extension without the dot. */
  extension: string;
  changeExtension: boolean;
  caseMode: "keep" | "lower" | "upper" | "title";
  /** Template with {n} for a counter and {name} for the processed name; "" disables. */
  template: string;
  start: number;
  step: number;
  pad: number;
}

export const DEFAULT_RENAME_RULES: RenameRules = {
  find: "",
  replace: "",
  useRegex: false,
  caseSensitive: false,
  prefix: "",
  suffix: "",
  extension: "",
  changeExtension: false,
  caseMode: "keep",
  template: "",
  start: 1,
  step: 1,
  pad: 0,
};

export interface RenamePreview {
  from: string;
  to: string;
  /** Problem with this row, or "" when it can be renamed. */
  problem: string;
  changed: boolean;
}

const INVALID_CHARS = /[<>:"/\\|?*\u0000-\u001f]/;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

export function splitName(name: string): { base: string; ext: string } {
  const dot = name.lastIndexOf(".");
  if (dot <= 0) return { base: name, ext: "" };
  return { base: name.slice(0, dot), ext: name.slice(dot + 1) };
}

function escapeRegex(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function applyCase(text: string, mode: RenameRules["caseMode"]): string {
  if (mode === "lower") return text.toLowerCase();
  if (mode === "upper") return text.toUpperCase();
  if (mode === "title") return text.toLowerCase().replace(/(^|[\s_\-.])(\p{L})/gu, (_, sep: string, ch: string) => sep + ch.toUpperCase());
  return text;
}

export function fileNameProblem(name: string): string {
  if (!name.trim()) return "文件名为空";
  if (INVALID_CHARS.test(name)) return "包含非法字符 \\ / : * ? \" < > |";
  if (/[. ]$/.test(name)) return "不能以空格或句点结尾";
  if (RESERVED.test(name)) return "是 Windows 保留名称";
  if (name.length > 255) return "文件名过长";
  return "";
}

/** One new name per input name, applying the rules in a fixed order. */
export function previewRename(names: string[], rules: RenameRules): RenamePreview[] {
  let pattern: RegExp | null = null;
  let patternError = "";
  if (rules.find) {
    try {
      pattern = new RegExp(rules.useRegex ? rules.find : escapeRegex(rules.find), rules.caseSensitive ? "g" : "gi");
    } catch (error) {
      patternError = `查找表达式无效：${error instanceof Error ? error.message : String(error)}`;
    }
  }
  const step = Number.isFinite(rules.step) ? rules.step : 1;
  const start = Number.isFinite(rules.start) ? rules.start : 1;
  const pad = Math.max(0, Math.min(10, Math.floor(rules.pad || 0)));
  const results: RenamePreview[] = names.map((from, index) => {
    if (patternError) return { from, to: from, problem: patternError, changed: false };
    const { base: originalBase, ext: originalExt } = splitName(from);
    let base = originalBase;
    if (pattern) base = base.replace(pattern, rules.replace);
    base = applyCase(base, rules.caseMode);
    if (rules.template) {
      const counter = String(start + index * step).padStart(pad, "0");
      base = rules.template.replace(/\{n\}/gi, counter).replace(/\{name\}/gi, base);
    }
    base = `${rules.prefix}${base}${rules.suffix}`;
    const ext = rules.changeExtension ? rules.extension.replace(/^\.+/, "") : originalExt;
    const to = ext ? `${base}.${ext}` : base;
    return { from, to, problem: fileNameProblem(to), changed: to !== from };
  });
  // Two files may not end up with the same name (Windows names ignore case).
  const counts = new Map<string, number>();
  for (const row of results) counts.set(row.to.toLowerCase(), (counts.get(row.to.toLowerCase()) ?? 0) + 1);
  for (const row of results) {
    if (!row.problem && (counts.get(row.to.toLowerCase()) ?? 0) > 1) row.problem = "与其他文件重名";
  }
  return results;
}

export interface RenameStep {
  from: string;
  to: string;
}

/**
 * Order renames inside one folder so none overwrites a file still waiting to
 * be renamed: a→b while b→c runs as b→c first; cycles go through a temporary
 * name. Names compare case-insensitively, as on NTFS.
 */
export function planRenames(pairs: RenameStep[], tempName: (index: number) => string): RenameStep[] {
  const pending = pairs.filter((pair) => pair.from !== pair.to);
  const steps: RenameStep[] = [];
  const sources = new Map(pending.map((pair) => [pair.from.toLowerCase(), pair]));
  let tempIndex = 0;
  while (sources.size > 0) {
    let progressed = false;
    for (const [key, pair] of sources) {
      const blocker = sources.get(pair.to.toLowerCase());
      // Case-only rename of the same file is not blocked by itself.
      if (!blocker || blocker === pair) {
        steps.push({ from: pair.from, to: pair.to });
        sources.delete(key);
        progressed = true;
      }
    }
    if (!progressed) {
      // Every remaining rename waits on another one: break a cycle.
      const [key, pair] = sources.entries().next().value as [string, RenameStep];
      const temp = tempName(tempIndex++);
      steps.push({ from: pair.from, to: temp });
      sources.delete(key);
      sources.set(temp.toLowerCase(), { from: temp, to: pair.to });
    }
  }
  return steps;
}
