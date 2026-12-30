export interface SystemCommand {
  id: string;
  title: string;
  subtitle: string;
  keywords: string[];
  /**
   * Start Menu app names that launch the same tool. When this command is shown,
   * indexed apps with these names are hidden so the tool is not listed twice.
   */
  aliases?: string[];
  iconSource?: string;
  run?:
    | { type: "exe"; target: string; args?: string[] }
    | { type: "uri"; target: string }
    | { type: "path"; target: string };
}

/**
 * Score a system command against the query; -1 when it does not match.
 *
 * An exact title or exact Start Menu alias outranks an exact keyword, and lives
 * in a higher relevance band: "终端" is the Start Menu name of Windows Terminal
 * (alias), while cmd.exe only lists it as a search keyword. Matching quality
 * thus decides between the two before usage history is consulted.
 */
export function scoreSystemCommand(
  command: Pick<SystemCommand, "title" | "keywords" | "aliases">,
  query: string,
  lower: string,
): number {
  const aliases = (command.aliases ?? []).map((alias) => alias.toLowerCase());
  if (command.title === query) return 1_350;
  if (aliases.includes(lower)) return 1_320;
  if (command.keywords.some((keyword) => keyword.toLowerCase() === lower)) return 1_250;
  const terms = [...command.keywords, ...(command.aliases ?? [])];
  const keywordMatches = terms.some((keyword) => {
    const normalized = keyword.toLowerCase();
    // Chinese keywords can match anywhere; ASCII keywords only at the start so
    // e.g. "block" does not surface the lock-screen command.
    return /[^\x00-\x7f]/.test(keyword)
      ? normalized.includes(lower)
      : normalized.startsWith(lower);
  });
  if (command.title.toLowerCase().includes(lower) || keywordMatches) {
    return 1_150;
  }
  return -1;
}
