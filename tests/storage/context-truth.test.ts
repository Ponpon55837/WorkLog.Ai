import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  matchesOf,
  taskContextTruth,
  taskTerms,
  withContextTotals,
  wordsOf,
} from "../../packages/storage/bench/equivalence/context-truth.mjs";
import { mulberry32 } from "../../packages/storage/bench/lib/synthetic-scale.mjs";
import { parseQueryWords, tokenize } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const tempDirs: string[] = [];

afterEach(() => {
  for (const dir of tempDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** One character of each kind a splitting rule tells apart. */
const ALPHABET = ["a", "B", "c", "f", "1", "_", "-", " ", "+", "#", ".", "中", "の", "ー", "한", "é", "́", "Ａ", "ß"];

const productTerms = (task: string) => [...new Set(parseQueryWords(task).flatMap((word) => word.terms))].slice(0, 32);

function* everyText(length: number, prefix = ""): Generator<string> {
  yield prefix;
  if (length === 0) return;
  for (const character of ALPHABET) yield* everyText(length - 1, prefix + character);
}

const pick = <Item>(random: () => number, items: readonly Item[]): Item => items[Math.floor(random() * items.length)]!;

describe("the word splitting of the task context truth", () => {
  it("splits every text of up to four characters of the alphabet as the product does", () => {
    const wrong: string[] = [];
    for (const text of everyText(4))
      if (JSON.stringify(wordsOf(text)) !== JSON.stringify(tokenize(text))) wrong.push(text);
    expect(wrong.slice(0, 10)).toEqual([]);
  });

  it("splits long random texts and takes a task's terms as the product does", () => {
    const random = mulberry32(17);
    const fragments = [
      ...ALPHABET,
      "C++",
      "c#",
      "F#",
      "XMLHttp",
      "getContext",
      "the",
      "什麼",
      "效能",
      "，",
      "。",
      "; ",
    ];
    for (let round = 0; round < 4_000; round += 1) {
      const text = Array.from({ length: 1 + Math.floor(random() * 60) }, () => pick(random, fragments)).join("");
      expect(wordsOf(text), text).toEqual(tokenize(text));
      expect(taskTerms(text), text).toEqual(productTerms(text));
    }
  });
});

/** Words a corpus and a task are drawn from: both cases, CJK, synonyms, identifiers, a prefix pair, stopwords. */
const VOCABULARY = [
  "Ledger",
  "ledger",
  "ledgers",
  "harbor",
  "sluiceGate",
  "gate",
  "the",
  "帳本",
  "帳本同步",
  "閘門",
  "效能",
  "performance",
  "route",
  "路由",
  "API",
  "C++",
  "kestrel",
  "osprey",
  "ferry",
  "buoy",
];

function corpus(seed: number) {
  const random = mulberry32(seed);
  const dir = makeTemporaryDirectory("work-intelligence-context-truth-");
  tempDirs.push(dir);
  const store = builtBeforeReads(new WorkIntelligenceStore(join(dir, "data.sqlite")));
  const words = (count: number) => Array.from({ length: count }, () => pick(random, VOCABULARY)).join(" ");
  const some = (chance: number) => random() < chance;
  const projects = ["one", "two"].map((name) => {
    const root = join(dir, name);
    mkdirSync(root);
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    return { id: project.id, root };
  });
  for (const [projectIndex, { root }] of projects.entries()) {
    for (let index = 0; index < 24; index += 1) {
      // Every sixth record repeats one text, so some scores are tied.
      const title = index % 6 === 0 ? "Ledger 帳本 sync" : `Note ${index} ${words(2)}`;
      const saved = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `session-${projectIndex}-${index}`,
        title,
        summary: index % 6 === 0 ? "Same text." : words(4),
        ...(some(0.5)
          ? {
              workSummary: {
                outcomes: [words(3)],
                scope: [],
                decisions: some(0.5) ? [words(3)] : [],
                verification: [],
                nextSteps: some(0.3) ? [words(3)] : [],
              },
            }
          : {}),
        ...(some(0.3) ? { handoffContent: `# ${words(2)}\n\n${words(5)}\n\n## ${words(1)}\n\n${words(4)}\n` } : {}),
        ...(some(0.3) ? { events: [{ type: "execution" as const, summary: words(3) }] } : {}),
        changedFiles: some(0.3) ? [`src/${pick(random, VOCABULARY)}/file.ts`] : [],
        verification: some(0.3) ? { status: "failed" as const, gaps: [words(3)] } : { status: "passed" as const },
      });
      if (saved.outcome !== "finalized") throw new Error("Expected a saved Session.");
      if (index % 11 === 5) store.setSessionVoid({ sessionId: saved.session.id, voided: true, reason: "test" });
      const recorded = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `knowledge-${projectIndex}-${index}`,
          kind: "pattern",
          title: index % 6 === 0 ? "Gate 閘門 rule" : `Rule ${index} ${words(2)}`,
          body: index % 6 === 0 ? "Same body." : words(5),
          ...(some(0.3) ? { tags: [pick(random, VOCABULARY)] } : {}),
          ...(some(0.3) ? { references: [`src/${pick(random, VOCABULARY)}.ts`] } : {}),
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected recorded Knowledge.");
      if (index % 9 === 4)
        store.updateKnowledge({ projectRoot: root, knowledgeId: recorded.knowledge.id, status: "archived" }, "agent");
    }
  }
  return { store, projects, task: () => words(1 + Math.floor(random() * 5)) };
}

describe("the matches of the task context truth", () => {
  it("are the records the store says it matched, shown and left out together", () => {
    let matches = 0;
    let unmatched = 0;
    for (let seed = 1; seed <= 4; seed += 1) {
      const { store, projects, task } = corpus(seed);
      try {
        const { id, root } = projects[0]!;
        for (let round = 0; round < 40; round += 1) {
          const text = task();
          const truth = matchesOf(store.databaseHandle, { projectId: id, task: text });
          for (const type of ["session", "knowledge"] as const) {
            const recalled = store.recall({ projectRoot: root, q: text, types: [type], limit: 30 });
            if (recalled.outcome !== "recall") throw new Error("Expected a recall.");
            expect(recalled.hits.map((hit) => hit.id).sort(), `${seed} ${type}: ${text}`).toEqual(
              [...truth.matched[type]].sort(),
            );
            matches += truth.matched[type].length;
            unmatched += 24 - truth.matched[type].length;
          }
          const context = store.getContext(root, { task: text });
          if (context.outcome !== "context") throw new Error("Expected a context.");
          for (const [type, section, lists] of [
            ["session", "relevant.sessions", [context.relevant!.sessions, context.recentSessions]],
            [
              "knowledge",
              "relevant.knowledge",
              [context.relevant!.knowledge, context.recentKnowledge, context.conventions?.items ?? []],
            ],
          ] as const) {
            const shown = new Set(
              [...lists, (context.relevant!.supplements ?? []).filter((item) => item.type === type)].flatMap((list) =>
                list.map((item) => item.id),
              ),
            );
            const left = context.omitted?.find((omission) => omission.section === section)?.count ?? 0;
            const expected = truth.matched[type];
            expect(expected.filter((match) => shown.has(match)).length + left, `${seed} ${section}: ${text}`).toBe(
              expected.length,
            );
          }
        }
      } finally {
        store.close();
      }
    }
    // The corpus must hold both answers, or the comparison says nothing.
    expect(matches).toBeGreaterThan(500);
    expect(unmatched).toBeGreaterThan(500);
  }, 120_000);

  it("gives each build totals that only the right count satisfies", () => {
    const { store, projects } = corpus(9);
    try {
      const truth = taskContextTruth(store.databaseHandle, { projectId: projects[0]!.id, task: "ledger 閘門" });
      const projection = {
        ids: [truth.matched.s[0]!, truth.matched.k[0]!],
        sections: ["s", "k"],
        facts: { relevantSessionsShownOrPopped: 1 },
        shown: { s: [truth.matched.s[0]!, truth.matched.s[0]!, "s:not-a-match"], k: [truth.matched.k[0]!] },
        leftOut: { s: truth.matched.s.length - 1, k: truth.matched.k.length - 1 },
      };
      const judged = withContextTotals({ base: projection, branch: projection, truth });
      expect(judged.branch.facts).toEqual({
        relevantSessionsTotal: truth.facts.relevantSessionsTotal,
        knowledgeTotal: truth.facts.knowledgeTotal,
        relevantSessionsListed: 1,
        knowledgeListed: 1,
      });
      expect(judged.truth.ids).toEqual([truth.matched.s[0], truth.matched.k[0]]);
    } finally {
      store.close();
    }
  });
});
