import assert from "node:assert/strict";
import test from "node:test";
import {
  decodeEntities,
  extractHtmlFragment,
  htmlToPlainText,
  isBlankPlainText,
  normalizePlainText,
  plainTextFromClipboard,
} from "../src/core/plain-text";

test("decodeEntities handles named and numeric entities", () => {
  assert.equal(decodeEntities("a &amp; b"), "a & b");
  assert.equal(decodeEntities("&lt;tag&gt;"), "<tag>");
  assert.equal(decodeEntities("&nbsp;x"), " x");
  assert.equal(decodeEntities("&#65;&#x42;"), "AB");
  assert.equal(decodeEntities("&unknown;"), "&unknown;", "未知实体保持原样");
  assert.equal(decodeEntities("100% & 50%"), "100% & 50%", "裸 & 不动");
});

test("htmlToPlainText keeps structure and drops markup", () => {
  const html =
    "<style>p{color:red}</style><p>第一段</p><p>第二段<br>换行</p>" +
    "<ul><li>甲</li><li>乙</li></ul>" +
    '<table><tr><td>a</td><td>b</td></tr></table><script>alert(1)</script>';
  const text = htmlToPlainText(html);
  assert.ok(!text.includes("color:red"), "style 被丢弃");
  assert.ok(!text.includes("alert"), "script 被丢弃");
  assert.ok(text.includes("第一段\n第二段\n换行"), `实际：${JSON.stringify(text)}`);
  assert.ok(text.includes("- 甲\n- 乙"), `列表保留标记：${JSON.stringify(text)}`);
  assert.ok(text.includes("a\tb"), "表格单元格用制表符分隔");
});

test("htmlToPlainText keeps blank lines inside code blocks", () => {
  const text = htmlToPlainText("<p>说明</p><pre>a\n\nb</pre><p>结束</p>");
  assert.equal(text, "说明\na\n\nb\n结束");
});

test("htmlToPlainText strips inline formatting without losing its text", () => {
  const text = htmlToPlainText('<span style="color:red"><b>加粗</b>与<i>斜体</i></span>');
  assert.equal(text, "加粗与斜体");
});

test("normalizePlainText cleans noise and blank-line runs", () => {
  assert.equal(normalizePlainText("a\r\n\r\n\r\nb"), "a\n\nb");
  assert.equal(normalizePlainText("  a  \n b\t\n"), "  a\n b");
  assert.equal(normalizePlainText("x\u00a0y"), "x y", "不换行空格变普通空格");
  assert.equal(normalizePlainText("a\u200bb\ufeffc"), "abc", "零宽字符被去掉");
  assert.equal(normalizePlainText("\n\n x \n\n"), " x");
  assert.equal(normalizePlainText(""), "");
});

test("plainTextFromClipboard prefers intact HTML and falls back to plain", () => {
  // Rich copy: HTML carries a list the plain variant flattened.
  assert.equal(
    plainTextFromClipboard({ text: "甲 乙", html: "<ul><li>甲</li><li>乙</li></ul>" }),
    "- 甲\n- 乙",
  );
  // No HTML at all.
  assert.equal(plainTextFromClipboard({ text: "纯文本" }), "纯文本");
  // Empty HTML (Word often writes <html></html>) keeps the plain text.
  assert.equal(plainTextFromClipboard({ text: "保留我", html: "<html></html>" }), "保留我");
  // Partial HTML that lost most of the text must not win.
  assert.equal(
    plainTextFromClipboard({ text: "很长的一段文字内容", html: "<b>长</b>" }),
    "很长的一段文字内容",
  );
  // Nothing on the clipboard.
  assert.equal(plainTextFromClipboard({ text: "  ", html: "" }), "");
});

test("isBlankPlainText recognises whitespace-only content", () => {
  assert.equal(isBlankPlainText(" \r\n\t"), true);
  assert.equal(isBlankPlainText("<p></p>"), true);
  assert.equal(isBlankPlainText("文本"), false);
});

test("extractHtmlFragment reads CF_HTML payloads", () => {
  const cfhtml =
    "Version:0.9\r\nStartHTML:0000000105\r\nEndHTML:0000000199\r\n" +
    "StartFragment:0000000141\r\nEndFragment:0000000163\r\n" +
    "<!--StartFragment--><b>你好</b><!--EndFragment-->";
  assert.equal(extractHtmlFragment(cfhtml), "<b>你好</b>");
  assert.equal(extractHtmlFragment("<p>纯片段</p>"), "<p>纯片段</p>");
  assert.equal(extractHtmlFragment(""), "");
  // Header without the fragment markers: start at the first tag.
  assert.equal(
    extractHtmlFragment("Version:0.9\r\nStartHTML:1\r\n<html><body>x</body></html>"),
    "<html><body>x</body></html>",
  );
  // A CF_HTML payload must not leak its header numbers into the pasted text.
  assert.equal(
    plainTextFromClipboard({ text: "你好", html: cfhtml }),
    "你好",
  );
});
