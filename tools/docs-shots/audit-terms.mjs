// Lists the button, page and tab names that the user-facing documents quote, checked against the interface strings.
//   node tools/docs-shots/audit-terms.mjs [--old=origin/main] [--json]
// "Old" is the interface the documents were written for: a name whose old key now holds other text was renamed.
import console from "node:console";
import { execFileSync } from "node:child_process";
import process from "node:process";
import ts from "typescript";

const args = process.argv.slice(2);
const oldRef = args.find((arg) => arg.startsWith("--old="))?.slice(6) ?? "origin/main";
const asJson = args.includes("--json");

const git = (...argv) => execFileSync("git", argv, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
const tracked = (ref, ...paths) =>
  git("ls-tree", "-r", "--name-only", ref, "--", ...paths)
    .split("\n")
    .filter(Boolean);
const read = (ref, file) => git("show", `${ref}:${file}`);

const DOCS = [
  "README.md",
  "README.zh-TW.md",
  "SECURITY.md",
  "CONTRIBUTING.md",
  "docs/user-guide.md",
  "docs/agent-setup.md",
  "docs/troubleshooting.md",
  "docs/rest-api.md",
  "docs/mcp-tools.md",
  "docs/standalone.md",
  "docs/service.md",
  "docs/plugins.md",
  "docs/architecture.md",
  "docs/architecture-diagram-format.md",
  "docs/work-record-and-report-format.md",
  "docs/release.md",
  "docs/release-checklist.md",
  "docs/testing.md",
  "docs/desktop/README.md",
  ".claude/skills/worklog-docs-writing/SKILL.md",
];
const SKILL_DIR = ".agents/skills/work-intelligence";

/** Every interface string of a commit, keyed by where it is defined, so a changed text under one key is a rename. */
function catalog(ref) {
  const entries = new Map();
  for (const locale of ["zh-TW", "en-US"]) {
    const walk = (node, path) => {
      for (const [name, value] of Object.entries(node)) {
        if (typeof value === "string") entries.set(`web.${locale}:${path}${name}`, value);
        else walk(value, `${path}${name}.`);
      }
    };
    walk(JSON.parse(read(ref, `apps/web/src/i18n/locales/${locale}.json`)), "");
  }
  const sources = tracked(ref, "apps/desktop/src", "packages/desktop-core/src/shell").filter((file) =>
    file.endsWith(".ts"),
  );
  for (const file of sources) {
    const source = ts.createSourceFile(file, read(ref, file), ts.ScriptTarget.Latest, true);
    const seen = new Map();
    const visit = (node, path) => {
      let next = path;
      if ((ts.isPropertyAssignment(node) || ts.isVariableDeclaration(node)) && ts.isIdentifier(node.name)) {
        next = [...path, node.name.text];
      }
      let text = null;
      if (ts.isStringLiteralLike(node)) text = node.text;
      else if (ts.isTemplateExpression(node)) {
        text = node.head.text + node.templateSpans.map((span) => `{x}${span.literal.text}`).join("");
      }
      if (text !== null && /[\p{Script=Han}]|^[A-Z][^/\\]*$/u.test(text)) {
        const base = `${file}:${next.join(".")}`;
        const index = seen.get(base) ?? 0;
        seen.set(base, index + 1);
        entries.set(`${base}#${index}`, text);
      }
      ts.forEachChild(node, (child) => visit(child, next));
    };
    visit(source, []);
  }
  return entries;
}

const normalize = (text) =>
  text
    .replace(/[`*]/g, "")
    .replace(/[…]|\.\.\./g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();

function bigrams(text) {
  const chars = [...normalize(text)];
  return new Set(chars.length < 2 ? chars : chars.slice(1).map((char, index) => chars[index] + char));
}
function similarity(left, right) {
  const a = bigrams(left);
  const b = bigrams(right);
  const shared = [...a].filter((gram) => b.has(gram)).length;
  return (2 * shared) / (a.size + b.size || 1);
}

const patternOf = (value) =>
  new RegExp(
    `^${normalize(value)
      .split(/\{[^}]*\}/)
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"))
      .join(".+")}$`,
  );

function index(entries) {
  const exact = new Map();
  const patterns = [];
  for (const [key, value] of entries) {
    const text = normalize(value);
    if (!text) continue;
    if (!exact.has(text)) exact.set(text, []);
    exact.get(text).push(key);
    // A template needs some fixed text of its own, or it would match anything.
    if (/\{[^}]*\}/.test(value) && text.replace(/\{[^}]*\}/g, "").length >= 3) patterns.push([patternOf(value), key]);
  }
  return { exact, patterns, values: [...new Set(entries.values())] };
}

function termsOf(file, markdown) {
  const found = [];
  let fenced = false;
  markdown.split("\n").forEach((line, row) => {
    if (/^\s*```/.test(line)) fenced = !fenced;
    if (fenced) return;
    const prose = line.replace(/`[^`]*`/g, "");
    for (const match of prose.matchAll(/「([^「」]{1,40})」|\*\*([^*]{1,40})\*\*|“([^”]{1,40})”|"([^"]{1,40})"/g)) {
      const quoted = match[1] ?? match[2] ?? match[3] ?? match[4];
      for (const term of quoted.split(/\s*(?:→|>)\s*/)) {
        const clean = term.replace(/[「」*]/g, "").trim();
        if (!clean || /[。！？；]$|^[\d\s.,%-]+$/.test(clean)) continue;
        // Words next to the quote that say it is something on screen.
        const around = `${prose.slice(Math.max(0, match.index - 14), match.index)} ${prose.slice(match.index + match[0].length, match.index + match[0].length + 14)}`;
        const control =
          /按|點|選|分頁|頁面|「.*頁|選單|按鈕|欄|區塊|click|press|choose|select|open|tab|button|menu|page/i.test(
            around,
          );
        found.push({ file, line: row + 1, term: clean, control });
      }
    }
  });
  return found;
}

const current = catalog("HEAD");
const previous = catalog(oldRef);
const now = index(current);
const before = index(previous);

function classify(term) {
  const text = normalize(term);
  if (now.exact.has(text) || now.patterns.some(([pattern]) => pattern.test(text))) return { status: "exists" };
  const oldKeys = before.exact.get(text) ?? before.patterns.filter(([p]) => p.test(text)).map(([, key]) => key);
  if (oldKeys.length > 0) {
    const renamed = [...new Set(oldKeys.map((key) => current.get(key)).filter(Boolean))];
    if (renamed.length > 0) return { status: "renamed", to: renamed.slice(0, 4) };
  }
  if (text.length >= 4 && now.values.some((value) => normalize(value).includes(text))) return { status: "part" };
  const near = now.values
    .map((value) => [similarity(term, value), value])
    .filter(([score]) => score >= 0.5)
    .sort((a, b) => b[0] - a[0] || a[1].localeCompare(b[1]))
    .slice(0, 2)
    .map(([, value]) => value);
  return { status: oldKeys.length > 0 ? "removed" : "unknown", ...(near.length > 0 ? { near } : {}) };
}

const docs = [...DOCS, ...tracked("HEAD", SKILL_DIR).filter((file) => file.endsWith(".md"))];
const present = new Set(tracked("HEAD", ...docs));
const rows = docs
  .filter((file) => present.has(file))
  .flatMap((file) => termsOf(file, read("HEAD", file)))
  .map((row) => ({ ...row, ...classify(row.term) }));

if (asJson) {
  console.log(JSON.stringify(rows, null, 2));
} else {
  const count = (status) => rows.filter((row) => row.status === status).length;
  console.log(`old=${oldRef} terms=${rows.length}`);
  for (const status of ["exists", "part", "renamed", "removed", "unknown"]) console.log(`${status}=${count(status)}`);
  const sections = [
    ["renamed", (row) => row.status === "renamed"],
    ["removed", (row) => row.status === "removed"],
    ["unknown, next to a control word (check these)", (row) => row.status === "unknown" && row.control],
    ["unknown, other quoted or bold text", (row) => row.status === "unknown" && !row.control],
  ];
  for (const [title, belongs] of sections) {
    console.log(`\n## ${title}`);
    const grouped = new Map();
    for (const row of rows.filter(belongs)) {
      const key = `${row.term}${row.to ? ` => ${row.to.join(" | ")}` : ""}${row.near ? ` ~ ${row.near.join(" | ")}` : ""}`;
      if (!grouped.has(key)) grouped.set(key, []);
      grouped.get(key).push(`${row.file}:${row.line}`);
    }
    for (const [key, places] of grouped) console.log(`- ${key} [${places.join(", ")}]`);
  }
}
