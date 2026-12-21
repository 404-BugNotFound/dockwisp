import vm from "node:vm";

export interface RegexTestInput {
  pattern: string;
  flags: string;
  text: string;
  /** When a string, the result includes `text` with every match replaced. */
  replacement?: string | null;
  limit?: number;
}

export interface RegexMatchInfo {
  index: number;
  end: number;
  text: string;
  groups: Array<string | null>;
  named: Record<string, string | null>;
}

export interface RegexTestResult {
  ok: boolean;
  error?: string;
  matches: RegexMatchInfo[];
  truncated: boolean;
  replaced?: string;
}

/**
 * Run a regex over text. Self-contained (no imports, no closures) because
 * testRegexSafely ships its source into a vm context with a timeout.
 */
export function testRegex(input: RegexTestInput): RegexTestResult {
  const limit = input.limit ?? 1000;
  const validFlags = /^[dgimsuyv]*$/;
  if (!validFlags.test(input.flags) || new Set(input.flags).size !== input.flags.length) {
    return { ok: false, error: "无效的修饰符", matches: [], truncated: false };
  }
  let regex: RegExp;
  try {
    regex = new RegExp(input.pattern, input.flags.includes("g") ? input.flags : input.flags + "g");
  } catch (error) {
    return { ok: false, error: error instanceof Error ? error.message : String(error), matches: [], truncated: false };
  }
  const matches: RegexMatchInfo[] = [];
  let truncated = false;
  if (input.pattern !== "") {
    const global = input.flags.includes("g");
    regex.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = regex.exec(input.text)) !== null) {
      if (matches.length >= limit) {
        truncated = true;
        break;
      }
      const named: Record<string, string | null> = {};
      for (const [key, value] of Object.entries(match.groups ?? {})) named[key] = value ?? null;
      matches.push({
        index: match.index,
        end: match.index + match[0].length,
        text: match[0],
        groups: match.slice(1).map((group) => (group === undefined ? null : group)),
        named,
      });
      if (match[0] === "") regex.lastIndex += 1;
      if (!global) break;
    }
  }
  const result: RegexTestResult = { ok: true, matches, truncated };
  if (typeof input.replacement === "string") {
    const replacer = new RegExp(input.pattern, input.flags);
    result.replaced = input.pattern === "" ? input.text : input.text.replace(replacer, input.replacement);
  }
  return result;
}

const SOURCE = `(${testRegex.toString()})(input)`;
let script: vm.Script | null = null;

/**
 * testRegex in a separate vm context with a time limit, so a catastrophic
 * pattern such as (a+)+$ cannot freeze the main process.
 */
export function testRegexSafely(input: RegexTestInput, timeoutMs = 1_000): RegexTestResult {
  script ??= new vm.Script(SOURCE);
  try {
    const result = script.runInNewContext({ input }, { timeout: timeoutMs }) as RegexTestResult;
    // Copy out of the foreign context so callers get plain objects.
    return JSON.parse(JSON.stringify(result)) as RegexTestResult;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      ok: false,
      error: /timed out/i.test(message) ? `匹配超过 ${timeoutMs} ms 已中止，表达式可能存在灾难性回溯` : message,
      matches: [],
      truncated: false,
    };
  }
}
