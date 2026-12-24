// relatedPending's candidate window (#659): the newest W pending items by walk order, at a cost that stops growing with
// the pending items, answering exactly as the read of every match did while no more than W qualify.
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import {
  identifiersIn,
  issueSpansIn,
  rankRelatedPendingWithin,
  sharesIdentifier,
  spansOverlap,
} from "../../packages/storage/src/outstanding-item-relevance.js";
import type { OutstandingItemFocus, RelatedPendingItem } from "../../packages/storage/src/outstanding-item-service.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { normalizePath, parseQueryWords } from "../../packages/storage/src/search-text.js";
import { capture, explain } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

const WINDOW = 2_000;
const SEEDED = { timeout: 120_000 };

type Answer = { items: RelatedPendingItem[]; total: number; completeness: { state: string } };

function relatedPending(f: Fixture, input: OutstandingItemFocus): Answer {
  return (
    f.store as unknown as { outstandingItems: { relatedPending(input: OutstandingItemFocus): Answer } }
  ).outstandingItems.relatedPending(input);
}

type Row = {
  id: string;
  text: string;
  position: number;
  project_id: string;
  source_session_id: string;
  title: string;
  summary: string;
  completed_at: string;
  changed_files_json: string;
};

const binary = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);

/**
 * The answer as it was computed before the window: every qualifying pending item (table scans, no index), newest Session
 * first, the first W scored and ordered. Only for worlds where at most W qualify.
 */
function everyMatch(f: Fixture, input: OutstandingItemFocus) {
  const excluded = new Set(input.excludeItemIds ?? []);
  const rows = (
    f.db
      .prepare(
        `SELECT i.id, i.text, i.position, i.project_id, i.source_session_id, s.title, s.summary, s.completed_at,
                s.changed_files_json
           FROM outstanding_items i NOT INDEXED
           JOIN sessions s ON s.id = i.source_session_id AND s.project_id = i.project_id
           JOIN projects p ON p.id = i.project_id
          WHERE i.status = 'pending' AND s.voided_at IS NULL AND p.status = 'tracked'`,
      )
      .all() as Row[]
  )
    .filter((row) => input.projectId === undefined || row.project_id === input.projectId)
    .filter((row) => row.source_session_id !== input.excludeSourceSessionId && !excluded.has(row.id))
    .sort(
      (a, b) =>
        binary(b.completed_at, a.completed_at) ||
        binary(b.source_session_id, a.source_session_id) ||
        a.position - b.position ||
        binary(a.id, b.id),
    );
  expect(rows.length).toBeLessThanOrEqual(WINDOW);
  const terms = [...new Set(parseQueryWords(input.task ?? "").flatMap((word) => word.terms))].slice(0, 24);
  const projects = f.db.prepare("SELECT name, root_path AS rootPath FROM projects").all() as Array<{
    name: string;
    rootPath: string;
  }>;
  const paths = (input.paths ?? []).map((path) => normalizePath(path, projects));
  const sources = [...new Set(input.sourceSessionIds ?? [])];
  const identifiers = identifiersIn(input.identifierText ?? "");
  const steps = (input.nextSteps ?? []).map(issueSpansIn);
  if (!terms.length && !paths.length && !sources.length && !identifiers.size && !steps.some((spans) => spans.length))
    return { items: [], total: 0 };
  const scoring = rows.map((row) => ({
    ...row,
    source_session_completed_at: row.completed_at,
    text_key: terms.length ? row.text.toLowerCase() : "",
    title_key: terms.length ? row.title.toLowerCase() : "",
    summary_key: terms.length ? row.summary.toLowerCase() : "",
  }));
  const { ranked } = rankRelatedPendingWithin(scoring, { terms, paths, sources }, Number.POSITIVE_INFINITY);
  const done = new Set(scoring.filter((row) => sharesIdentifier(row.text, identifiers)).map((row) => row.id));
  const duplicateOf = new Map<string, number>();
  for (const row of scoring) {
    const index = steps.findIndex((spans) => spansOverlap(spans, issueSpansIn(row.text)));
    if (index >= 0) duplicateOf.set(row.id, index);
  }
  const rankedIds = new Set(ranked.map((row) => row.id));
  const prioritized = done.size
    ? [
        ...ranked.filter((row) => done.has(row.id)),
        ...scoring.filter((row) => done.has(row.id) && !rankedIds.has(row.id)),
        ...ranked.filter((row) => !done.has(row.id)),
      ]
    : ranked;
  const leading = scoring.filter((row) => duplicateOf.has(row.id)).slice(0, 3);
  const ordered = [...leading, ...prioritized.filter((row) => !leading.some((other) => other.id === row.id))];
  return {
    items: ordered.slice(0, 5).map((row) => ({
      id: row.id,
      text: row.text,
      sourceSessionId: row.source_session_id,
      possiblyDone: done.has(row.id),
      possibleDuplicateOf: duplicateOf.get(row.id),
    })),
    total: ordered.length,
  };
}

function shown(answer: Answer) {
  return {
    items: answer.items.map((item) => ({
      id: item.id,
      text: item.text,
      sourceSessionId: item.sourceSessionId,
      possiblyDone: item.possiblyDone === true,
      possibleDuplicateOf: item.possibleDuplicateOf,
    })),
    total: answer.total,
  };
}

function seededRandom(seed: number) {
  let state = seed;
  return (below: number) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return (state >>> 8) % below;
  };
}

const WORDS = ["lease", "renewal", "valve", "quartz", "relay", "#12", "#13-#15", "#14", "v2.3.4", "drawer"];

/** Three projects whose Sessions arrive out of completion order, some voided, each leaving a few items. */
function randomWorld(seed: number) {
  const random = seededRandom(seed);
  const word = () => WORDS[random(WORDS.length)]!;
  const f = fixture();
  const projects = [f.project("alpha"), f.project("beta"), f.project("gamma")];
  const sessions: string[] = [];
  for (let index = 0; index < 30; index += 1) {
    const project = projects[random(projects.length)]!;
    const result = f.store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `s-${index}`,
      title: `${word()} ${word()}`,
      summary: `${word()} ${word()}`,
      completedAt: new Date(Date.UTC(2026, 0, 1 + random(20))).toISOString(),
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: Array.from({ length: 1 + random(4) }, (_, step) => `${word()} ${word()} step ${index}-${step}`),
      },
      changedFiles: [`src/${word().replace("#", "n")}.ts`],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Could not finalize.");
    sessions.push(result.session.id);
  }
  for (let index = 0; index < 5; index += 1)
    f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(sessions[random(sessions.length)]!);
  const items = (f.db.prepare("SELECT id FROM outstanding_items ORDER BY id").all() as Array<{ id: string }>).map(
    (row) => row.id,
  );
  const focus = (): OutstandingItemFocus => ({
    ...(random(2) ? { projectId: projects[random(projects.length)]!.id } : {}),
    task: `${word()} ${word()}`,
    ...(random(2) ? { paths: [`src/${word().replace("#", "n")}.ts`] } : {}),
    ...(random(2) ? { sourceSessionIds: [sessions[random(sessions.length)]!] } : {}),
    ...(random(2) ? { excludeSourceSessionId: sessions[random(sessions.length)]! } : {}),
    ...(random(2) ? { excludeItemIds: [items[random(items.length)]!, items[random(items.length)]!] } : {}),
    ...(random(2) ? { identifierText: `Did ${word()} and ${word()}` } : {}),
    ...(random(2) ? { nextSteps: [word(), word()] } : {}),
  });
  return { f, focus };
}

/** `count` pending items of one source Session, spread over `projects` projects. */
function pending(count: number, projects = 1) {
  const f = fixture();
  const owners = Array.from({ length: projects }, (_, index) => f.project(`p-${index}`));
  for (const [index, owner] of owners.entries()) {
    const source = f.finalize(owner, `source-${index}`, {
      completedAt: "2026-02-01T00:00:00.000Z",
      files: [],
      nextSteps: ["Check the lease renewal"],
    });
    const template = f.db.prepare("SELECT * FROM outstanding_items WHERE source_session_id = ?").get(source) as Record<
      string,
      unknown
    >;
    const add = copyRows(f.db, "outstanding_items", template);
    const share = Math.floor(count / projects) + (index < count % projects ? 1 : 0);
    f.db.exec("BEGIN");
    for (let item = 1; item < share; item += 1) add({ id: `${index}-${item}`, position: item });
    f.db.exec("COMMIT");
  }
  return { f, owners };
}

describe("related pending within the window", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8])("answers as the read of every match did (world %i)", (seed) => {
    const { f, focus } = randomWorld(seed);
    for (let index = 0; index < 40; index += 1) {
      const input = focus();
      const answer = relatedPending(f, input);
      expect(shown(answer), JSON.stringify(input)).toEqual(everyMatch(f, input));
      expect(answer.completeness).toEqual({ state: "complete" });
    }
  });
});

describe("related pending at the window", () => {
  it.each([1, 3])("is complete at exactly W qualifying items over %i projects, and partial at W + 1", SEEDED, (n) => {
    for (const count of [WINDOW, WINDOW + 1]) {
      const { f, owners } = pending(count, n);
      // Newer than every qualifying item and none of them qualifying: an excluded Session, excluded IDs, a voided one.
      const extra = (key: string) =>
        f.finalize(owners[0]!, key, {
          completedAt: "2026-03-01T00:00:00.000Z",
          files: [],
          nextSteps: [`${key} lease renewal`],
        });
      const excludedSource = extra("excluded-source");
      const voided = extra("voided");
      const excludedSessionItems = extra("excluded-items");
      f.db.prepare("UPDATE sessions SET voided_at = completed_at WHERE id = ?").run(voided);
      const excludeItemIds = (
        f.db
          .prepare("SELECT id FROM outstanding_items WHERE source_session_id = ?")
          .all(excludedSessionItems) as Array<{
          id: string;
        }>
      ).map((row) => row.id);
      const answer = relatedPending(f, {
        task: "lease renewal",
        excludeSourceSessionId: excludedSource,
        excludeItemIds,
      });
      expect(answer.total).toBe(WINDOW);
      expect(answer.completeness).toMatchObject(
        count === WINDOW
          ? { state: "complete" }
          : { state: "partial", reason: "scan_window", unresumable: { examined: WINDOW, limit: WINDOW } },
      );
    }
  });

  it.runIf(vmStepsAvailable())("takes at most 1.25 times the steps at 20,000 items as at 2,001", SEEDED, () => {
    const [small, large] = [2_001, 20_000].map((count) => {
      const { f, owners } = pending(count);
      const { totals } = withReadProbe(f.db, () =>
        relatedPending(f, { projectId: owners[0]!.id, task: "lease renewal" }),
      );
      return totals.vmSteps!;
    });
    expect(large).toBeLessThanOrEqual(1.25 * small!);
  });

  it("walks each project's items through the walk index, with no sorter", () => {
    const { f } = pending(10, 2);
    const calls = capture(f.db, /idx_outstanding_items_project_status_walk/, () =>
      relatedPending(f, { task: "lease renewal", excludeItemIds: ["x"] }),
    );
    expect(calls).toHaveLength(2);
    const detail = explain(f.db as DatabaseSync, calls[0]!);
    expect(detail).toMatch(
      /SEARCH i USING INDEX idx_outstanding_items_project_status_walk \(project_id=\? AND status=\?\)/,
    );
    expect(detail).not.toContain("TEMP B-TREE");
  });
});

describe("possiblyDone reads the numbers, not their spelling", () => {
  it.each([
    ["#0571", "Closed #571"],
    ["#570-#572", "Closed #571"],
    ["/pull/571", "Closed #0571"],
    ["release 1.7.36", "Released v1.7.36"],
    ["release v1.7.36", "Released 1.7.36"],
  ])("marks %s after %s", (step, identifierText) => {
    const f = fixture();
    const owner = f.project("ids");
    f.finalize(owner, "source", {
      completedAt: "2026-02-01T00:00:00.000Z",
      files: [],
      nextSteps: [`Verify ${step}`, "Verify #999 and 9.9.9"],
    });
    const answer = relatedPending(f, { projectId: owner.id, identifierText });
    expect(answer.items.map((item) => [item.text, item.possiblyDone])).toEqual([[`Verify ${step}`, true]]);
  });
});
