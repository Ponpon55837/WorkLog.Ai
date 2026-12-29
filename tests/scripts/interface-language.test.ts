// A sentence written in one place in Chinese is Chinese for a person who chose English. This reads the string constants
// of the product as syntax trees: Chinese belongs in a table with both languages, and what is left is listed below with
// who sees it. It does not see text put together from character codes, or Chinese in a Vue template (none has any).
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const CHINESE = /\p{Script=Han}/u;
const ENGLISH_KEYS = new Set(["en-US", "en"]);
/** `const zhTW` beside `const en`, or `const STATES_ZH` beside `const STATES_EN`. */
const CHINESE_TABLE = /^(?:zhTW|ZH_\w+|\w+_ZH)$/;

/** Answers and instructions an Agent reads. They are Chinese in every language, by decision. */
const FOR_AGENTS: Record<string, string> = {
  "apps/mcp/src/contracts.ts": "the contracts MCP sends",
  "apps/mcp/src/server.ts": "the exact words a tool asks an Agent to write",
  "packages/storage/src/agent-review-unchecked.ts": "notes in an Agent review request",
  "packages/storage/src/context-recall-service.ts": "why a context left something out; no screen shows it",
  "packages/storage/src/knowledge-page-reminder.ts": "a reminder in an MCP answer",
  "packages/storage/src/verification-gaps-hint.ts": "a hint in an MCP answer",
};

/** Words the product looks for in what a person wrote. */
const COMPARED: Record<string, string> = {
  "packages/storage/src/search-text.ts": "words a search skips",
  "packages/storage/src/search-repository.ts": "words a search skips or gives less weight",
  "packages/storage/src/transient-next-steps.ts": "phrases found in next steps; the one hint is for Agents",
};

const CODE = "nobody: the Web shows its own sentence for the code or status";
const IMPORT = "a person importing or exporting: the next step of #724, with its table ready";
const STORED = "a person reading a record: stored with it, and shown as it was written";
const GUIDE = "a person reading English: the heading of a guide that is written in Chinese";
const AGENT = "an Agent, in an MCP answer";

/** What is left, by file: how many, and who sees it. A count only goes down; write the lower one here. */
const LEFT: Record<string, { count: number; seenBy: string }> = {
  "apps/mcp/src/eval-recall-core.ts": { count: 19, seenBy: "a developer, running pnpm eval:recall" },
  "apps/server/src/routes/desktop.ts": { count: 3, seenBy: CODE },
  "apps/server/src/routes/projects.ts": { count: 12, seenBy: CODE },
  "apps/server/src/routes/system.ts": { count: 7, seenBy: CODE },
  "apps/server/src/routes/usage.ts": { count: 7, seenBy: CODE },
  "apps/web/src/components/domain/SynthesisBlock.vue": { count: 1, seenBy: "nobody: compared with a stored summary" },
  "apps/web/src/i18n/index.ts": { count: 1, seenBy: "everyone: a language is listed under its own name" },
  "packages/core/src/bounded-text.ts": { count: 1, seenBy: AGENT },
  "packages/core/src/index.ts": { count: 7, seenBy: `${STORED} (the default Knowledge pages, and 資料不足)` },
  "packages/desktop-core/src/shell/i18n.ts": { count: 1, seenBy: GUIDE },
  "packages/desktop-core/src/shell/setup-i18n.ts": { count: 1, seenBy: GUIDE },
  "packages/schema/src/index.ts": { count: 16, seenBy: `${IMPORT}; an Agent, in the summary contract` },
  "packages/shared/src/app-version.ts": { count: 1, seenBy: "a developer, building with a broken package.json" },
  "packages/shared/src/mcp-runtime.ts": { count: 5, seenBy: `${AGENT}; the Web writes its own` },
  "packages/shared/src/sqlite-version.ts": { count: 1, seenBy: GUIDE },
  "packages/storage/src/agent-review-service.ts": { count: 4, seenBy: `${AGENT}; one is stored with the request` },
  "packages/storage/src/baseline-reattribution.ts": { count: 2, seenBy: STORED },
  "packages/storage/src/changed-file-observation.ts": { count: 1, seenBy: STORED },
  "packages/storage/src/context-pending-column.ts": { count: 2, seenBy: AGENT },
  "packages/storage/src/diagram-service.ts": { count: 1, seenBy: AGENT },
  "packages/storage/src/knowledge-page-source-review.ts": { count: 1, seenBy: `${AGENT}; the Web writes its own` },
  "packages/storage/src/metadata-backfill-service.ts": { count: 1, seenBy: STORED },
  "packages/storage/src/missing-parents.ts": { count: 1, seenBy: `${STORED}, in both languages` },
  "packages/storage/src/outstanding-cleanup-service.ts": { count: 2, seenBy: AGENT },
  "packages/storage/src/outstanding-item-service.ts": { count: 6, seenBy: AGENT },
  "packages/storage/src/project-data-export.ts": { count: 3, seenBy: IMPORT },
  "packages/storage/src/project-data-import-parents.ts": { count: 4, seenBy: IMPORT },
  "packages/storage/src/project-data-import-stream.ts": { count: 4, seenBy: IMPORT },
  "packages/storage/src/project-data-json-shapes.ts": { count: 14, seenBy: IMPORT },
  "packages/storage/src/project-data-overwritten.ts": { count: 4, seenBy: STORED },
  "packages/storage/src/project-data-references.ts": { count: 39, seenBy: IMPORT },
  "packages/storage/src/project-data-stored-lists.ts": { count: 2, seenBy: IMPORT },
  "packages/storage/src/project-data-transfer.ts": { count: 33, seenBy: IMPORT },
  "packages/storage/src/report-synthesis-service.ts": { count: 1, seenBy: STORED },
  "packages/storage/src/report-versions.ts": { count: 1, seenBy: STORED },
  "packages/storage/src/schema-migrations.ts": { count: 1, seenBy: STORED },
  "packages/storage/src/segment-base.ts": { count: 1, seenBy: STORED },
  "packages/storage/src/session-content-time.ts": { count: 1, seenBy: CODE },
  "packages/storage/src/session-record-service.ts": { count: 10, seenBy: STORED },
  "packages/storage/src/stalled-requests.ts": { count: 4, seenBy: STORED },
  "packages/storage/src/start-source.ts": { count: 1, seenBy: STORED },
  "packages/storage/src/store.ts": { count: 5, seenBy: `${AGENT}; two are stored with the Session` },
};

/** Two Chinese sentences that may share an English one, each with why nothing is lost. */
const SAME_ENGLISH: Record<string, string> = {
  "": "examples of Chinese phrases, which the English contract leaves out",
  "In progress": "a verification that has not ended, in the two layouts of a report",
  "maintain the database": "the same action, on a button and in a sentence",
  Change: "the button that changes the port, and a column of a report that compares two periods",
  Service: "the row that says the state of the service, and its heading",
  Projects: "a count of projects, and the projects",
  "Not set up": "nothing set up yet, for the service and for an Agent",
  "Managed elsewhere": "set up by something else, for the service and for an Agent",
  "Cancelled. Nothing was changed.": "nothing changed, in both",
  Decisions: "the decisions of a report, in its two layouts",
  "passed with gaps": "the same verification result, in two sentences",
  "(count) => `${count} more`": "more of a list, whatever it lists",
};

interface Reading {
  /** Chinese outside a table with both languages. */
  chinese: string[];
  /** Tables with Chinese and no English beside it. */
  oneLanguage: string[];
  /** Each sentence of a table: its Chinese and its English, as written. */
  pairs: { chinese: string; english: string | undefined }[];
}

function nameOf(node: ts.PropertyAssignment | ts.VariableDeclaration): string {
  return ts.isStringLiteral(node.name) || ts.isIdentifier(node.name) ? node.name.text : "";
}

function literalText(node: ts.Node, source: ts.SourceFile): string | undefined {
  if (ts.isStringLiteralLike(node)) return node.text;
  return ts.isTemplateExpression(node) ? node.getText(source) : undefined;
}

/** The English beside a Chinese property or constant, or undefined when there is none. */
function englishBeside(node: ts.PropertyAssignment | ts.VariableDeclaration): ts.Expression | undefined {
  if (ts.isPropertyAssignment(node)) {
    const beside = node.parent.properties.find(
      (other) => ts.isPropertyAssignment(other) && ENGLISH_KEYS.has(nameOf(other)),
    );
    return beside && ts.isPropertyAssignment(beside) ? beside.initializer : undefined;
  }
  const wanted = nameOf(node) === "zhTW" ? "en" : nameOf(node).replace("ZH", "EN");
  for (const statement of node.getSourceFile().statements) {
    if (!ts.isVariableStatement(statement)) continue;
    const beside = statement.declarationList.declarations.find((declaration) => nameOf(declaration) === wanted);
    if (beside) return beside.initializer;
  }
  return undefined;
}

function isChineseTable(node: ts.Node): node is ts.PropertyAssignment | ts.VariableDeclaration {
  if (ts.isPropertyAssignment(node)) return nameOf(node) === "zh-TW";
  return ts.isVariableDeclaration(node) && CHINESE_TABLE.test(nameOf(node));
}

/** A sentence as text, whether it is written as a constant or as a function without parameters. */
function sentenceOf(node: ts.Expression, source: ts.SourceFile): string {
  const written = ts.isArrowFunction(node) && node.parameters.length === 0 ? node.body : node;
  return ts.isStringLiteralLike(written) ? written.text : written.getText(source);
}

/** Pairs the sentences of two tables by property name; what is not a table is one sentence. */
function pairSentences(chinese: ts.Expression, english: ts.Expression, source: ts.SourceFile): Reading["pairs"] {
  if (!ts.isObjectLiteralExpression(chinese) || !ts.isObjectLiteralExpression(english)) {
    return [{ chinese: sentenceOf(chinese, source), english: sentenceOf(english, source) }];
  }
  return chinese.properties.flatMap((property) => {
    if (!ts.isPropertyAssignment(property)) return [];
    const beside = english.properties.find(
      (other) => ts.isPropertyAssignment(other) && nameOf(other) === nameOf(property),
    );
    return beside && ts.isPropertyAssignment(beside)
      ? pairSentences(property.initializer, beside.initializer, source)
      : [{ chinese: sentenceOf(property.initializer, source), english: undefined }];
  });
}

function read(file: string, text: string): Reading {
  const reading: Reading = { chinese: [], oneLanguage: [], pairs: [] };
  const code = file.endsWith(".vue")
    ? [...text.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].map((match) => match[1]).join("\n")
    : text;
  const source = ts.createSourceFile(file, code, ts.ScriptTarget.Latest, true);
  const visit = (node: ts.Node): void => {
    if (isChineseTable(node) && node.initializer && CHINESE.test(node.initializer.getText(source))) {
      const english = englishBeside(node);
      if (english) reading.pairs.push(...pairSentences(node.initializer, english, source));
      else reading.oneLanguage.push(nameOf(node));
      return;
    }
    const literal = literalText(node, source);
    if (literal !== undefined && CHINESE.test(literal)) {
      reading.chinese.push(literal);
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reading;
}

const files = execFileSync(
  "git",
  ["ls-files", "-co", "--exclude-standard", "packages/*/src/*", "apps/*/src/*", "scripts/entry/*"],
  {
    cwd: repositoryRoot,
    encoding: "utf8",
  },
)
  .split("\n")
  .filter((file) => /\.(?:m?[jt]s|vue)$/.test(file));
const readings = new Map<string, Reading>();
for (const file of files) {
  const text = readFileSync(`${repositoryRoot}/${file}`, "utf8");
  if (CHINESE.test(text)) readings.set(file, read(file, text));
}

describe("the language of the interface", () => {
  it("reads the product", () => {
    expect(files.length).toBeGreaterThan(500);
    expect([...readings.values()].reduce((sum, reading) => sum + reading.pairs.length, 0)).toBeGreaterThan(1000);
  });

  it("finds Chinese written in one place, and a table without its English", () => {
    expect(read("a.ts", 'fail("找不到資料庫。");').chinese).toEqual(["找不到資料庫。"]);
    expect(read("a.ts", "fail(`找不到 ${name}。`);").chinese).toEqual(["`找不到 ${name}。`"]);
    expect(read("a.vue", '<script setup>\nconst a = "找不到";\n</script>').chinese).toEqual(["找不到"]);
    expect(read("a.ts", 'const T = { a: { "zh-TW": "找不到", "en-US": "Not found" } };')).toEqual({
      chinese: [],
      oneLanguage: [],
      pairs: [{ chinese: "找不到", english: "Not found" }],
    });
    expect(read("a.ts", 'const T = { a: { "zh-TW": "找不到" } };').oneLanguage).toEqual(["zh-TW"]);
    expect(read("a.ts", 'const STATES_ZH = { a: "找不到" };').oneLanguage).toEqual(["STATES_ZH"]);
  });

  it("has no Chinese in one place beyond what is listed", () => {
    const found: Record<string, number> = {};
    for (const [file, { chinese }] of readings) {
      if (chinese.length > 0 && !(file in FOR_AGENTS) && !(file in COMPARED)) found[file] = chinese.length;
    }
    expect(found, "write it in a table with both languages; a lower count goes in LEFT").toEqual(
      Object.fromEntries(Object.entries(LEFT).map(([file, { count }]) => [file, count])),
    );
  });

  it("lists no file that has no Chinese left", () => {
    const listed = [...Object.keys(FOR_AGENTS), ...Object.keys(COMPARED)];
    expect(listed.filter((file) => !readings.get(file)?.chinese.length)).toEqual([]);
  });

  it("writes every sentence in both languages", () => {
    const wrong = [...readings].flatMap(([file, { oneLanguage, pairs }]) => [
      ...oneLanguage.map((name) => `${file}: ${name}`),
      ...pairs.filter(({ english }) => english === undefined).map(({ chinese }) => `${file}: ${chinese}`),
    ]);
    expect(wrong).toEqual([]);
  });

  it("says two different things in two different sentences", () => {
    const byEnglish = new Map<string, Set<string>>();
    for (const { pairs } of readings.values()) {
      for (const { chinese, english } of pairs) {
        if (english === undefined) continue;
        byEnglish.set(english, (byEnglish.get(english) ?? new Set()).add(chinese));
      }
    }
    const shared = [...byEnglish].filter(([, chinese]) => chinese.size > 1);
    const unexplained = shared.filter(([english]) => !(english in SAME_ENGLISH));
    expect(unexplained.map(([english, chinese]) => ({ english, chinese: [...chinese] }))).toEqual([]);
    expect(Object.keys(SAME_ENGLISH).filter((english) => !shared.some(([other]) => other === english))).toEqual([]);
  });
});
