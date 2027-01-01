import { rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { pathExact, pathKey, type KnowledgeRecord, type KnowledgeStaleness } from "../../packages/core/src/index.js";
import { compileAppliesTo } from "../../packages/storage/src/applies-to-match.js";
import { normalizePath } from "../../packages/storage/src/search-text.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { openedKnowledge } from "../helpers/opened-knowledge.js";
import { withoutChangeLabels } from "../helpers/staleness-labels.js";
import { buildProjections } from "../helpers/build-projections.js";
import { holdClock } from "../helpers/held-clock.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

interface OracleSession {
  id: string;
  title: string;
  completedAt: string;
  files: Array<{ raw: string; normalized: string }>;
}

interface OracleSignals {
  possiblyStale?: KnowledgeStaleness;
  broadChangesSince?: number;
}

const exactOf = (raw: string): string => pathExact(raw)!;

/** Sessions that listed more than 20 files only count toward broadChangesSince; the breadth is the project-wide one:
 * the share of the newest 200 focused Sessions (own Sessions included) that touch appliesTo. */
function oracleStaleness(
  knowledge: KnowledgeRecord,
  sessions: OracleSession[],
  contexts: Array<{ name: string; rootPath: string }>,
): OracleSignals {
  const matchers = knowledge.appliesTo
    .map((pattern) => normalizePath(pattern, contexts))
    .filter(Boolean)
    .map((pattern) => compileAppliesTo(pattern));
  const excluded = new Set([knowledge.sessionId, knowledge.lastConfirmedSessionId].filter(Boolean));
  const since =
    knowledge.lastConfirmedAt && knowledge.lastConfirmedAt > knowledge.createdAt
      ? knowledge.lastConfirmedAt
      : knowledge.createdAt;
  let newest: KnowledgeStaleness | undefined;
  let sessionCount = 0;
  let broadSessions = 0;
  const matches = (session: OracleSession): boolean =>
    session.files.some((file) => matchers.some((matcher) => matcher(file.normalized)));
  const window = sessions.filter((session) => session.files.length >= 1 && session.files.length <= 20).slice(-200);
  const compared = window.length;
  const windowTouched = window.filter(matches).length;
  for (const session of sessions) {
    if (session.completedAt <= since || excluded.has(session.id)) {
      continue;
    }
    // The first spelling in byte order speaks for the names that differ only in case, and is what is shown.
    const spellings = new Map<string, OracleSession["files"][number]>();
    for (const file of [...session.files].sort((a, b) => (exactOf(a.raw) < exactOf(b.raw) ? -1 : 1))) {
      const key = pathKey(exactOf(file.raw));
      if (!spellings.has(key)) spellings.set(key, file);
    }
    const paths = [...spellings.values()]
      .filter((file) => matchers.some((matches) => matches(file.normalized)))
      .map((file) => exactOf(file.raw));
    if (paths.length === 0) {
      continue;
    }
    if (session.files.length > 20) {
      broadSessions += 1;
      continue;
    }
    sessionCount += 1;
    newest = {
      sessionId: session.id,
      sessionTitle: session.title,
      completedAt: session.completedAt,
      paths: paths.slice(0, 5),
      sessionCount: 0,
      reason: "applies_to_changed",
    };
  }
  const broad = broadSessions > 0 ? { broadChangesSince: broadSessions } : {};
  if (!newest) return broad;
  return {
    possiblyStale: {
      ...newest,
      sessionCount,
      reason: compared >= 10 && windowTouched / compared > 0.15 ? "broad_applies_to" : "applies_to_changed",
      appliesToBreadth: {
        share: Math.round((windowTouched / compared) * 1000) / 1000,
        sessions: compared,
        windowLimit: 200,
      },
    },
    ...broad,
  };
}

describe("Knowledge staleness index equivalence", () => {
  it("returns exactly what the per-file matcher returns across globs, literals, Windows paths, projects, void, and equal timestamps", () => {
    const directory = makeTemporaryDirectory("work-intelligence-staleness-eq-");
    tempDirs.push(directory);
    const databasePath = join(directory, "eq.sqlite");
    const rootA = join(directory, "apiary");
    const rootB = join(directory, "burrow");
    const store = new WorkIntelligenceStore(databasePath);
    buildProjections(store);
    stores.push(store);
    const alpha = store.addProject("Apiary", rootA);
    const beta = store.addProject("Burrow", rootB);
    store.updateProject(alpha.id, { status: "tracked" });
    store.updateProject(beta.id, { status: "tracked" });

    holdClock();
    vi.setSystemTime(Date.UTC(2030, 0, 1));
    const tick = () => vi.setSystemTime(Date.now() + 60_000);
    let counter = 0;
    const finalize = (root: string, changedFiles: string[], extra: Record<string, unknown> = {}, advance = true) => {
      if (advance) tick();
      counter += 1;
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `eq-${counter}`,
        title: `Session ${counter}`,
        summary: `Summary ${counter}.`,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles,
        verification: { status: "passed" },
        ...extra,
      });
      if (result.outcome !== "finalized") throw new Error("Expected finalize");
      return result;
    };
    const record = (root: string, appliesTo: string[], advance = true) => {
      if (advance) tick();
      counter += 1;
      const result = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `eq-k-${counter}`,
          kind: "gotcha",
          title: `Hive ${counter}`,
          body: "Queen excluder must be checked first.",
          appliesTo,
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
      return result.knowledge;
    };

    const stored = (knowledge: KnowledgeRecord, appliesTo: string[]): KnowledgeRecord => {
      const write = store.databaseHandle.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?");
      write.run(JSON.stringify(appliesTo), knowledge.id);
      return { ...knowledge, appliesTo };
    };

    const early = [
      record(rootA, ["src/hive/**"]),
      record(rootA, ["src/hive/*.ts", "docs/readme.md"]),
      record(rootA, ["src/hive/queen.ts"]),
      record(rootA, ["src/**/queen.ts"]),
      record(rootA, ["src/a?c.ts"]),
      record(rootA, ["queen.ts"]),
      record(rootA, ["src/hive"]),
      record(rootA, ["feature-*/index.ts", "src/feature-*/index.ts"]),
      // As an earlier version stored one: a write refuses an absolute path now.
      stored(record(rootA, ["src/a.ts"]), [`${rootA}/src/hive/queen.ts`]),
      record(rootA, ["Apiary/src/drone/"]),
      record(rootA, ["SRC\\Hive\\Drone.ts"]),
      record(rootA, ["src/hive/queen.ts", "src/hive/queen.ts", "  "]),
      record(rootA, ["**"]),
      record(rootA, ["*.md"]),
      record(rootA, ["src/a.b.ts", "src/(x)+[y].ts"]),
      record(rootB, ["src/hive/**"]),
    ];
    const sameInstant = record(rootA, ["src/hive/**"], false);
    // Sessions completed at the very same instant as the Knowledge above must not count as "later".
    finalize(rootA, ["src/hive/same-instant.ts"], {}, false);

    finalize(rootA, [
      "src/hive/queen.ts",
      "SRC\\Hive\\Queen.ts",
      "./src/hive/drone.ts:12",
      "src/hive/worker.ts#L10-L20",
      "Apiary/src/hive/nurse.ts",
      `${rootA}/src/hive/guard.ts`,
      "src/hive/forager.ts",
      "src/hive/scout.ts",
      "docs/readme.md",
    ]);
    finalize(rootA, ["docs/README.md", "src/abc.ts", "src/a.b.ts", "src/(x)+[y].ts", "README.md"]);
    finalize(rootA, ["packages/core/src/hive/queen.ts", "feature-one/index.ts", "src/feature-two/index.ts"]);
    finalize(rootA, ["src/drone/a.ts", "src/drone/deep/b.ts", "src/hive.ts", "queen.ts", "src/queen.ts"]);
    finalize(rootA, ["src/hive/queen.ts"]);
    finalize(rootB, ["src/hive/queen.ts", "src/hive/other.ts"]);
    finalize(rootA, [
      "src/hive/bulk-rename.ts",
      "src/hive/queen.ts",
      ...Array.from({ length: 20 }, (_, index) => `vendor/bulk/file-${index}.ts`),
    ]);
    const voided = finalize(rootA, ["src/hive/voided-only.ts", "src/hive/queen.ts"]);
    finalize(rootA, ["src/hive/queen.ts"]);

    const late = record(rootA, ["src/hive/**", "src/**/queen.ts"]);
    const own = finalize(rootA, ["src/hive/own.ts"], {});
    const owning = store.recordKnowledge(
      {
        projectRoot: rootA,
        idempotencyKey: "eq-owning",
        kind: "gotcha",
        title: "Owning",
        body: "Created from a Session.",
        sessionId: own.session.id,
        appliesTo: ["src/hive/**"],
      },
      "agent",
    );
    if (owning.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge");
    const confirmed = early[0]!;
    finalize(rootA, ["src/hive/confirming.ts"], { appliedKnowledgeIds: [confirmed.id] });
    finalize(rootA, ["src/hive/after-confirm.ts", "src/drone/after.ts"]);
    finalize(rootA, ["src/hive/final.ts"], { appliedKnowledgeIds: [late.id] });
    finalize(rootA, ["src/hive/final-2.ts"]);

    const reader = new DatabaseSync(databasePath);
    try {
      reader
        .prepare("UPDATE sessions SET voided_at = ? WHERE id = ?")
        .run("2030-02-01T00:00:00.000Z", voided.session.id);
      for (const [project, root] of [
        [alpha, rootA],
        [beta, rootB],
      ] as const) {
        const rows = reader
          .prepare(
            "SELECT id, title, completed_at, changed_files_json FROM sessions WHERE project_id = ? AND voided_at IS NULL ORDER BY completed_at ASC, walk_seq ASC",
          )
          .all(project.id) as Array<{ id: string; title: string; completed_at: string; changed_files_json: string }>;
        const contexts = [{ name: project.name, rootPath: project.rootPath }];
        const sessions: OracleSession[] = rows.map((row) => ({
          id: row.id,
          title: row.title,
          completedAt: row.completed_at,
          files: (JSON.parse(row.changed_files_json) as string[]).map((raw) => ({
            raw,
            normalized: normalizePath(raw, contexts),
          })),
        }));
        const result = store.searchKnowledge({ projectRoot: root, status: "active", limit: 100 });
        if (result.outcome !== "knowledge") throw new Error("Expected Knowledge result");
        expect(result.items.length).toBeGreaterThan(0);
        let stale = 0;
        let broad = 0;
        for (const item of result.items) {
          const expected = oracleStaleness(item, sessions, contexts);
          const label = `${item.title} ${JSON.stringify(item.appliesTo)}`;
          const opened = openedKnowledge(store, root, item.id);
          expect(withoutChangeLabels(opened.possiblyStale), label).toEqual(expected.possiblyStale);
          expect(opened.broadChangesSince, label).toEqual(expected.broadChangesSince);
          // The list tells the same newest change, and no count.
          const { sessionCount: _count, ...listed } = expected.possiblyStale ?? {};
          expect(item.possiblyStale, label).toEqual(expected.possiblyStale && listed);
          expect(item, label).not.toHaveProperty("broadChangesSince");
          if (expected.possiblyStale) stale += 1;
          if (expected.broadChangesSince) broad += 1;
        }
        if (project.id === alpha.id) expect(broad).toBeGreaterThan(0);
        expect(stale).toBeGreaterThan(0);
        const byId = new Map(result.items.map((item) => [item.id, item]));
        if (project.id === alpha.id) {
          expect(byId.get(sameInstant.id)?.possiblyStale?.sessionId).not.toBe(undefined);
          expect(byId.get(sameInstant.id)?.possiblyStale?.paths).not.toContain("src/hive/same-instant.ts");
          expect(byId.get(owning.knowledge.id)?.possiblyStale?.sessionId).not.toBe(own.session.id);
        }
      }
    } finally {
      reader.close();
    }
  });
});
