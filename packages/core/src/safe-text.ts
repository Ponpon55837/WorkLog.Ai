/** Stored text written into a Markdown file so it reads as text: no HTML, links, headings, lists or tables of its own. */
export function reportMarkdownText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replace(/[\\`*_{}[\]()#+!|~]/g, "\\$&")
    .replace(/(^|\n)([-=])/g, "$1\\$2")
    .replace(/(^|\n)(\d+)\.(?=\s|$)/g, "$1$2\\.");
}

/** A part of a download's file name: ASCII letters, digits, CJK and hyphens only, at most 60 characters. */
export function filenamePart(value: string, fallback: string): string {
  const normalized = value
    .normalize("NFKC")
    .replace(/[^a-zA-Z0-9\u4e00-\u9fff]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return normalized || fallback;
}
