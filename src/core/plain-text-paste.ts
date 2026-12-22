export interface PasteClipboardSnapshot {
  types: readonly string[];
  text: string;
  uriList?: string;
}

export interface PlainTextPasteCandidate {
  text: string;
  source: "html" | "uri-list" | "rich-text";
}

export interface PlainTextCopyFeedback {
  ok: boolean;
  message: string;
}

/**
 * Build the contextual action for one paste event. A plain text-only paste is
 * deliberately ignored, so normal pasting does not add an extra result row.
 */
export function plainTextPasteCandidate(
  snapshot: PasteClipboardSnapshot,
): PlainTextPasteCandidate | null {
  const types = snapshot.types.map((type) => type.toLowerCase());
  const hasHtml = types.includes("text/html");
  const hasUriList = types.includes("text/uri-list");
  const hasRichText = types.some((type) =>
    type === "text/rtf" || type === "text/richedit" || type.includes("richtext"),
  );
  if (!hasHtml && !hasUriList && !hasRichText) return null;

  const text = snapshot.text || (hasUriList ? snapshot.uriList ?? "" : "");
  if (!text.trim()) return null;
  return {
    text,
    source: hasHtml ? "html" : hasUriList ? "uri-list" : "rich-text",
  };
}

/** Stable UI feedback after the main process attempts the retrying write. */
export function plainTextCopyFeedback(result: { ok: boolean; message?: string }): PlainTextCopyFeedback {
  return result.ok
    ? { ok: true, message: "已复制" }
    : { ok: false, message: result.message || "复制失败" };
}
