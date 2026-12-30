import type { SearchMatch } from "./types";

/**
 * Coarse relevance bands keep usage from crossing a meaningful match boundary.
 * Usage only breaks ties between candidates whose matcher scores describe a
 * similar quality of match. The original score remains the next tie-breaker.
 */
export function relevanceBand(score: number): number {
  if (score >= 2_000) return 7; // exact alias binding
  if (score >= 1_600) return 6; // explicit shortcut / computed tool
  if (score >= 1_300) return 5; // exact system command title or Start Menu alias
  if (score >= 1_200) return 4; // exact or otherwise very strong match
  if (score >= 900) return 3; // prefix / token match
  if (score >= 600) return 2; // substring / pinyin
  return 1; // fuzzy and fallback suggestions
}

/** Stable, unified launcher ordering for results that have a search query. */
export function rankSearchMatches(
  matches: SearchMatch[],
  usageBoost: (id: string) => number,
  limit = Number.POSITIVE_INFINITY,
): SearchMatch[] {
  return matches
    .map((match, index) => ({ match, index, usage: usageBoost(match.id) }))
    .sort(
      (left, right) =>
        Number(right.match.pinned === true) - Number(left.match.pinned === true) ||
        relevanceBand(right.match.score) - relevanceBand(left.match.score) ||
        right.usage - left.usage ||
        right.match.score - left.match.score ||
        left.match.title.length - right.match.title.length ||
        left.match.title.localeCompare(right.match.title) ||
        left.index - right.index,
    )
    .slice(0, limit)
    .map(({ match }) => match);
}
