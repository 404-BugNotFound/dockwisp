export type JsonMode = "format" | "minify";

export interface JsonFormatOptions {
  mode: JsonMode;
  /** Spaces per level, or "tab". */
  indent?: number | "tab";
  sortKeys?: boolean;
}

export interface JsonFormatResult {
  ok: boolean;
  output: string;
  error?: { message: string; line: number; column: number; position: number };
}

function sortDeep(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortDeep);
  if (value && typeof value === "object") {
    const result: Record<string, unknown> = {};
    for (const key of Object.keys(value as Record<string, unknown>).sort()) {
      result[key] = sortDeep((value as Record<string, unknown>)[key]);
    }
    return result;
  }
  return value;
}

/** 1-based line and column of a 0-based offset. */
export function lineColumn(text: string, position: number): { line: number; column: number } {
  const before = text.slice(0, Math.max(0, Math.min(position, text.length)));
  const lines = before.split("\n");
  return { line: lines.length, column: lines[lines.length - 1].length + 1 };
}

/**
 * Offset of the first syntax error in `text`, found with a small JSON
 * scanner. Newer V8 messages (Unexpected token '}', ..."snippet" is not valid
 * JSON) no longer include the position.
 */
export function jsonErrorOffset(text: string): number {
  let index = 0;
  const fail = (): never => {
    throw index;
  };
  const space = (): void => {
    while (index < text.length && " \t\n\r".includes(text[index])) index += 1;
  };
  const literal = (word: string): void => {
    for (const char of word) {
      if (text[index] !== char) fail();
      index += 1;
    }
  };
  const string = (): void => {
    index += 1;
    while (index < text.length) {
      const char = text[index];
      if (char === '"') {
        index += 1;
        return;
      }
      if (char < " ") fail();
      if (char === "\\") {
        index += 1;
        const escape = text[index];
        if (escape === "u") {
          for (let digit = 0; digit < 4; digit += 1) {
            index += 1;
            if (!/[0-9a-f]/i.test(text[index] ?? "")) fail();
          }
        } else if (!'"\\/bfnrt'.includes(escape ?? "x")) fail();
      }
      index += 1;
    }
    fail();
  };
  const number = (): void => {
    const match = /^-?(0|[1-9]\d*)(\.\d+)?([eE][+-]?\d+)?/.exec(text.slice(index));
    if (!match) fail();
    index += match![0].length;
  };
  const value = (): void => {
    space();
    const char = text[index];
    if (char === "{") {
      index += 1;
      space();
      if (text[index] === "}") {
        index += 1;
        return;
      }
      for (;;) {
        space();
        if (text[index] !== '"') fail();
        string();
        space();
        if (text[index] !== ":") fail();
        index += 1;
        value();
        space();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "}") {
          index += 1;
          return;
        }
        fail();
      }
    }
    if (char === "[") {
      index += 1;
      space();
      if (text[index] === "]") {
        index += 1;
        return;
      }
      for (;;) {
        value();
        space();
        if (text[index] === ",") {
          index += 1;
          continue;
        }
        if (text[index] === "]") {
          index += 1;
          return;
        }
        fail();
      }
    }
    if (char === '"') return string();
    if (char === "t") return literal("true");
    if (char === "f") return literal("false");
    if (char === "n") return literal("null");
    number();
  };
  try {
    value();
    space();
    if (index < text.length) fail();
  } catch (offset) {
    if (typeof offset === "number") return Math.min(offset, text.length);
    throw offset;
  }
  return text.length;
}

/** Where V8 says a JSON.parse error is, as an offset into `text`. */
function errorPosition(message: string, text: string): number {
  const position = message.match(/at position (\d+)/i);
  if (position) return Number(position[1]);
  return jsonErrorOffset(text);
}

export function formatJson(input: string, options: JsonFormatOptions): JsonFormatResult {
  const text = input.replace(/^\uFEFF/, "");
  if (!text.trim()) return { ok: false, output: "", error: { message: "内容为空", line: 1, column: 1, position: 0 } };
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const position = errorPosition(message, text);
    const { line, column } = lineColumn(text, position);
    return { ok: false, output: "", error: { message, line, column, position } };
  }
  const value = options.sortKeys ? sortDeep(parsed) : parsed;
  if (options.mode === "minify") return { ok: true, output: JSON.stringify(value) };
  const indent = options.indent === "tab" ? "\t" : Math.max(1, Math.min(8, options.indent ?? 2));
  return { ok: true, output: JSON.stringify(value, null, indent) };
}
