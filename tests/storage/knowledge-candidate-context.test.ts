import { mkdtempSync, rmSync } from "node:fs";
import type { DatabaseSync } from "node:sqlite";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  serializedLength,
  type FinalizeSessionInput,
  type KnowledgeCandidateContext,
} from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { setProjectRoot } from "../helpers/project-rows.js";

/** One UTF-16 unit that JSON writes as six characters. */
const wide = (units: number) => "\u0001".repeat(units);
const EMPTY = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

function setup() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-candidate-context-"));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => {
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const project = store.addProject("Meadow", root);
  store.updateProject(project.id, { status: "tracked" });
  const db = (store as unknown as { db: DatabaseSync }).db;
  const finalize = (key: string, fields: Partial<FinalizeSessionInput> = {}): string => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: key,
      summary: `Summary of ${key}.`,
      changedFiles: [],
      verification: { status: "passed" },
      ...fields,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  /** Opens a request that names exactly these Sessions. */
  const request = (ids: readonly string[]): string => {
    const opened = store.requestKnowledgeCandidates(root);
    if (opened.outcome !== "knowledge_candidate_request") throw new Error(opened.outcome);
    db.prepare("UPDATE knowledge_candidate_requests SET source_session_ids_json = ?").run(JSON.stringify(ids));
    return opened.request.id;
  };
  /** The context as the MCP returns it: with `server` beside it. */
  const read = (server: object = { restartRequired: false }): KnowledgeCandidateContext & { server: object } => {
    const context = store.getKnowledgeCandidateContext({
      projectRoot: root,
      budget: {
        capacity: AGENT_ANSWER_CHARACTERS,
        frame: (answer) => serializedLength({ ...answer, server }) - 1,
      },
    });
    if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
    const answer = { ...context, server };
    expect(serializedLength(answer)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
    return answer;
  };
  const rename = (from: string, to: string): void => {
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE sessions SET id = ? WHERE id = ?").run(to, from);
  };
  return { root, store, db, projectId: project.id, finalize, request, read, rename };
}

const times = <T>(count: number, make: (index: number) => T): T[] => Array.from({ length: count }, (_, i) => make(i));
const long = (label: string) => ({
  ...EMPTY,
  decisions: times(20, (index) => `${label} ${index} ${"a".repeat(2_000)}`),
});

describe("the candidate context in one answer", () => {
  it("fills the answer to its size with ten long Sessions beside a server status wider than the reserve", () => {
    const { finalize, request, read } = setup();
    request(times(10, (index) => finalize(`s-${index}`, { workSummary: long(`d${index}`) })));
    const answer = read({ message: "m".repeat(1_000) });
    expect(answer.sessions).toHaveLength(10);
    // Every separator is counted, and no more: the shares are spent to the last character.
    expect(serializedLength(answer)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS - 20);
    for (const session of answer.sessions) {
      expect(session).toMatchObject({ truncated: true, sections: { decisions: 20, outcomes: 0, nextSteps: 0 } });
      const { decisions } = session.workSummary!;
      expect(decisions).toHaveLength(1);
      expect(decisions[0]).toMatch(/^d\d 0 a+…$/);
    }
  });

  it("gives one long Session what nine short ones leave", () => {
    const { finalize, request, read } = setup();
    const short = times(9, (index) =>
      finalize(`short-${index}`, { workSummary: { ...EMPTY, outcomes: [`Short outcome ${index}.`] } }),
    );
    request([...short.slice(0, 4), finalize("long", { workSummary: long("decision") }), ...short.slice(4)]);
    const { sessions } = read();
    const [longest, ...others] = [...sessions].sort((a, b) => serializedLength(b) - serializedLength(a));
    // An equal split would stop it at a tenth of the answer.
    expect(serializedLength(longest)).toBeGreaterThan(AGENT_ANSWER_CHARACTERS / 2);
    expect(longest).toMatchObject({ title: "long", truncated: true });
    for (const session of others) {
      expect(session).not.toHaveProperty("truncated");
      expect(session.workSummary!.outcomes).toHaveLength(1);
    }
  });

  it("fills decisions, then outcomes, then nextSteps, and says how many each section stores", () => {
    const { finalize, request, read } = setup();
    request([
      finalize("ordered", {
        workSummary: {
          ...EMPTY,
          nextSteps: ["Next step."],
          outcomes: times(12, (index) => `outcome ${index} ${"b".repeat(2_500)}`),
          decisions: ["First decision.", "Second decision."],
        },
        handoffContent: "# Handoff\nThe whole text stays in the Session.",
      }),
    ]);
    const answer = read();
    const [session] = answer.sessions;
    expect(session).toMatchObject({
      sections: { decisions: 2, outcomes: 12, nextSteps: 1 },
      hasHandoff: true,
      truncated: true,
    });
    expect(session!.workSummary!.decisions).toEqual(["First decision.", "Second decision."]);
    expect(session!.workSummary!.outcomes).toHaveLength(10);
    expect(session!.workSummary!.outcomes.at(-1)).toMatch(/…$/);
    expect(session!.workSummary!.nextSteps).toEqual([]);
    expect(JSON.stringify(answer)).not.toContain("The whole text stays");
  });

  it("gives the start of the summary when the three sections are empty", () => {
    const { db, finalize, request, read } = setup();
    const scope = finalize("scope only", { workSummary: { ...EMPTY, scope: ["Scope."] }, summary: "All in here." });
    const cut = finalize("verification only", {
      workSummary: { ...EMPTY, verification: ["Checked."] },
      summary: "s".repeat(500),
    });
    const none = finalize("no sections");
    const unreadable = finalize("unreadable", { workSummary: long("decision") });
    db.prepare("UPDATE sessions SET work_summary_json = '{\"decisions\": [' WHERE id = ?").run(unreadable);
    const partly = finalize("partly", { workSummary: { ...EMPTY, decisions: ["Kept."] } });
    db.prepare(
      'UPDATE sessions SET work_summary_json = \'{"decisions":["Kept."],"outcomes":"no list"}\' WHERE id = ?',
    ).run(partly);
    request([scope, cut, none, unreadable, partly]);
    const empty = { decisions: 0, outcomes: 0, nextSteps: 0 };
    const { sessions } = read();
    expect(sessions[0]).toMatchObject({ sections: empty, summary: "All in here.", hasHandoff: false });
    expect(sessions[0]).not.toHaveProperty("truncated");
    expect(sessions[1]).toMatchObject({ sections: empty, summary: `${"s".repeat(239)}…`, truncated: true });
    expect(sessions[2]).toMatchObject({ sections: empty, summary: "Summary of no sections." });
    // What cannot be read is missing, not empty.
    expect(sessions[3]).toMatchObject({ sections: empty, summary: "Summary of unreadable.", truncated: true });
    // One section that is no list costs that section alone.
    expect(sessions[4]).toMatchObject({
      sections: { decisions: 1, outcomes: 0, nextSteps: 0 },
      workSummary: { decisions: ["Kept."], outcomes: [], nextSteps: [] },
    });
    expect(sessions[4]).not.toHaveProperty("truncated");
  });

  it("marks a Session whose only cut is its title, and never splits a surrogate pair", () => {
    const { finalize, request, read } = setup();
    request([
      finalize("long title", {
        title: `${"t".repeat(198)}😀😀`,
        workSummary: { ...EMPTY, outcomes: ["Whole."] },
      }),
    ]);
    const [session] = read().sessions;
    expect(session).toMatchObject({ title: `${"t".repeat(198)}…`, truncated: true });
    expect(session!.workSummary!.outcomes).toEqual(["Whole."]);
  });

  it("counts a source whose id is too wide, and lists the others", () => {
    const { finalize, request, read, rename } = setup();
    const [first, second, third] = times(3, (index) =>
      finalize(`s-${index}`, { workSummary: { ...EMPTY, outcomes: [`Outcome ${index}.`] } }),
    ) as [string, string, string];
    const long200 = "x".repeat(200);
    rename(second, long200);
    request([first, long200, third]);
    const answer = read();
    expect(answer.sessions.map(({ id }) => id)).toEqual([first, third]);
    expect(answer.unlistedSessionCount).toBe(1);
    expect(answer.request).toMatchObject({ sourceSessionCount: 3 });
    expect(answer.request).not.toHaveProperty("sourceSessionIds");
  });

  it("answers with counts alone when ten ids of 3,000 characters leave no Session to list", () => {
    const { finalize, request, read, rename } = setup();
    const ids = times(10, (index) => {
      const id = `${index}${"y".repeat(2_999)}`;
      rename(finalize(`s-${index}`, { workSummary: long("d") }), id);
      return id;
    });
    request(ids);
    expect(read()).toMatchObject({ sessions: [], unlistedSessionCount: 10, request: { sourceSessionCount: 10 } });
  });

  it("counts voided sources apart from those past the tenth", () => {
    const { db, finalize, request, read } = setup();
    const ids = times(13, (index) => finalize(`s-${index}`));
    request(ids);
    const voidOne = (id: string) =>
      db.prepare("UPDATE sessions SET voided_at = '2026-01-02T00:00:00.000Z' WHERE id = ?").run(id);
    voidOne(ids[0]!);
    const some = read();
    expect(some.sessions.map(({ id }) => id)).toEqual(ids.slice(1, 11));
    expect(some).toMatchObject({ unlistedSessionCount: 2, unavailableSessionCount: 1 });
    ids.slice(1).forEach(voidOne);
    const all = read();
    expect(all).toMatchObject({ sessions: [], unavailableSessionCount: 13, request: { sourceSessionCount: 13 } });
    expect(all).not.toHaveProperty("unlistedSessionCount");
  });

  it("keeps an id and a title for every Session beside a full title list, escapes and a wide server status", () => {
    const { store, root, db, finalize, request, read } = setup();
    for (let index = 0; index < 40; index += 1) {
      const saved = store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `k-${index}`,
          kind: "gotcha",
          title: `${index} ${wide(116)}`,
          body: "Fictional gotcha.",
        },
        "agent",
      );
      if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
    }
    db.prepare("UPDATE projects SET name = ?").run(wide(5_000));
    request(
      times(10, (index) =>
        finalize(`s-${index}`, {
          title: `${index}${wide(299)}`,
          workSummary: { ...EMPTY, outcomes: times(20, () => wide(4_000)) },
        }),
      ),
    );
    const sizes = [200, 5_000, 12_000].map((width) => {
      const answer = read({ message: "m".repeat(width) });
      expect(answer.sessions.map(({ title }) => title[0])).toEqual(times(10, String));
      expect(answer.sessions.every(({ truncated, sections }) => truncated && sections.outcomes === 20)).toBe(true);
      expect(answer.request).toMatchObject({ projectNameTruncated: true });
      const shown = answer.existingKnowledge.active?.gotcha?.length ?? 0;
      expect(shown + (answer.existingKnowledgeOmitted?.active ?? 0)).toBe(40);
      return serializedLength(answer.existingKnowledge);
    });
    // The titles have their 12,000 characters while every Session keeps its own; then they give way.
    expect(sizes[0]).toBeGreaterThan(11_000);
    expect(sizes[2]).toBeLessThan(sizes[0]!);
  });

  it("marks a request id and a project id too wide for an answer, in the context and in its refusals", () => {
    const { store, db, finalize, request, read } = setup();
    request([finalize("one")]);
    db.exec("PRAGMA foreign_keys = OFF");
    const requestId = "r".repeat(200);
    db.prepare("UPDATE knowledge_candidate_requests SET id = ?").run(requestId);
    const { request: shown } = read();
    expect(shown).toMatchObject({ idOmitted: "too_wide", status: "processing", sourceSessionCount: 1 });
    expect(shown).not.toHaveProperty("id");
    db.prepare("UPDATE knowledge_candidate_requests SET status = 'cancelled', failure_reason = ?").run(wide(9_000));
    const closed = store.getKnowledgeCandidateContext({ requestId });
    expect(closed).toMatchObject({
      outcome: "request_not_open",
      request: { idOmitted: "too_wide", failureReasonTruncated: true, sourceSessionCount: 1 },
    });
    expect(serializedLength(closed)).toBeLessThan(2_000);
  });

  it("cuts the folder of a project it refuses only when the answer cannot hold it", () => {
    const { store, db, projectId, finalize, request } = setup();
    const requestId = request([finalize("one")]);
    store.updateProject(projectId, { status: "paused" });
    expect(store.getKnowledgeCandidateContext({ requestId })).not.toHaveProperty("projectRootTruncated");
    setProjectRoot(db, `/${"p".repeat(30_000)}`, { form: "as-written" });
    const refused = store.getKnowledgeCandidateContext({ requestId });
    expect(refused).toMatchObject({ outcome: "skipped", projectRootTruncated: true });
    expect(serializedLength(refused)).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
  });
});
