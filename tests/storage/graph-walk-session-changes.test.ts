import { describe, expect, it } from "vitest";
import { mulberry32 } from "../helpers/graph-world.js";
import { at, type Fixture, fixture } from "../helpers/repro-fixture.js";

// Sessions voided, restored or permanently deleted between graph pages (graph red team round 7, advisor's finding).
// The steps run Sessions, Knowledge under voided Sessions, Knowledge citing no Session, so voiding or deleting a
// Session only moves its Knowledge to a step still ahead: it is listed, possibly twice under the same node ID.
// Restoring a voided Session behind the cursor is the one change that hides its Knowledge (a display-class list).
// Synthetic data only.

function knowledgeOn(f: Fixture, root: string, key: string, sessionId?: string): string {
  const recorded = f.store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: key,
      kind: "gotcha",
      title: key,
      body: "Synthetic.",
      ...(sessionId ? { sessionId } : {}),
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  return `knowledge:${recorded.knowledge.id}`;
}

/** One tracked project: 4 voided Sessions with 2 Knowledge items each, and 3 live Sessions; no legacy rows. */
function walkDeletingVoided(when: "voided-step" | "session-step") {
  const f = fixture({ onDisk: true });
  const a = f.project("a");
  const sessions: string[] = [];
  const items = new Map<string, number>();
  for (let index = 0; index < 4; index += 1) {
    const id = f.finalize(a, `s-${index}`, { completedAt: at(1 + index), files: [] });
    sessions.push(id);
    for (let j = 0; j < 2; j += 1) items.set(knowledgeOn(f, a.root, `k-${index}-${j}`, id), 0);
  }
  for (let index = 0; index < 3; index += 1) f.finalize(a, `live-${index}`, { completedAt: at(10 + index), files: [] });
  for (const id of sessions) f.store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" });
  let cursor: string | undefined;
  let changed = false;
  let last: { state: string } | undefined;
  for (let page = 0; page < 100; page += 1) {
    const result = f.store.getGraph({ pageSize: 3, ...(cursor ? { cursor } : {}) });
    if (result.outcome !== "graph") throw new Error(result.outcome);
    let saw = false;
    for (const node of result.nodes)
      if (items.has(node.id)) {
        items.set(node.id, items.get(node.id)! + 1);
        saw = true;
      }
    last = result.completeness;
    if (!result.nextCursor) break;
    cursor = result.nextCursor;
    // The oldest voided Session, which the voided step reaches last.
    if (!changed && (when === "voided-step" ? saw : result.pageInfo.phase === "sessions")) {
      changed = true;
      expect(f.store.deleteSession(sessions[0]!).outcome).toBe("session_deleted");
    }
  }
  expect(changed).toBe(true);
  return { counts: [...items.values()], last };
}

describe("Knowledge of a voided Session deleted mid-walk", () => {
  it("is listed when the delete lands inside the voided-Session step", () => {
    const { counts, last } = walkDeletingVoided("voided-step");
    expect(last?.state).toBe("complete");
    // 42e102b6 (Knowledge citing no Session listed before Knowledge under voided Sessions): 2 of 8 missing.
    expect(
      counts.every((count) => count >= 1),
      JSON.stringify(counts),
    ).toBe(true);
  });

  it("is listed when the delete lands inside the Session step", () => {
    const { counts, last } = walkDeletingVoided("session-step");
    expect(last?.state).toBe("complete");
    expect(
      counts.every((count) => count >= 1),
      JSON.stringify(counts),
    ).toBe(true);
  });
});

describe("Sessions voided, restored and deleted between pages", () => {
  for (const change of ["void", "delete", "restore", "rewrite", "mixed"] as const)
    it(`lists every Knowledge item whose own row and Session were not restored or rewritten (${change})`, () => {
      const report: string[] = [];
      let changes = 0;
      for (let seed = 1; seed <= 4; seed += 1) {
        const random = mulberry32(seed * 7_727 + change.length);
        const pick = (n: number) => Math.floor(random() * n);
        for (const pageSize of [3, 4, 7]) {
          const f = fixture({ onDisk: true });
          const projects = [f.project("one"), f.project("two")];
          const sessionsOf = new Map<string, string[]>();
          const sessionOf = new Map<string, string | undefined>();
          const projectOf = new Map<string, string>();
          for (const [place, project] of projects.entries()) {
            const sessions: string[] = [];
            for (let index = 0; index < 3 + pick(5); index += 1) {
              const id = f.finalize(project, `${place}-s-${index}`, {
                completedAt: at(1 + pick(20), index),
                files: [],
              });
              sessions.push(id);
              for (let j = 0; j < pick(4); j += 1) {
                const item = knowledgeOn(f, project.root, `${place}-k-${index}-${j}`, id);
                sessionOf.set(item, id);
                projectOf.set(item, project.id);
              }
            }
            for (let j = 0; j < pick(4); j += 1) {
              const item = knowledgeOn(f, project.root, `${place}-u-${j}`);
              sessionOf.set(item, undefined);
              projectOf.set(item, project.id);
            }
            for (const id of sessions)
              if (pick(3) === 0) f.store.setSessionVoid({ sessionId: id, voided: true, reason: "synthetic" });
            sessionsOf.set(project.id, sessions);
          }
          const isVoided = (id: string) =>
            (f.db.prepare("SELECT voided_at FROM sessions WHERE id = ?").get(id) as { voided_at: string | null })
              ?.voided_at !== null;
          // Items whose Session was restored, or whose own row was rewritten: outside the guarantee.
          const excused = new Set<string>();
          const seen = new Map<string, number>();
          let cursor: string | undefined;
          let ended = false;
          for (let page = 0; page < 500; page += 1) {
            const result = f.store.getGraph({ pageSize, maxEdges: 3, ...(cursor ? { cursor } : {}) });
            if (result.outcome !== "graph") throw new Error(`Got ${result.outcome}.`);
            for (const node of result.nodes)
              if (node.kind === "knowledge") seen.set(node.id, (seen.get(node.id) ?? 0) + 1);
            if (!result.nextCursor) {
              ended = true;
              break;
            }
            cursor = result.nextCursor;
            if (pick(2) === 0) continue;
            const project = projects[pick(projects.length)]!;
            const sessions = sessionsOf.get(project.id)!;
            if (sessions.length === 0) continue;
            const session = sessions[pick(sessions.length)]!;
            const kind = change === "mixed" ? (["void", "delete", "restore", "rewrite"] as const)[pick(4)]! : change;
            changes += 1;
            if (kind === "void") f.store.setSessionVoid({ sessionId: session, voided: true, reason: "synthetic" });
            if (kind === "delete") {
              f.store.setSessionVoid({ sessionId: session, voided: true, reason: "synthetic" });
              expect(f.store.deleteSession(session).outcome).toBe("session_deleted");
              sessions.splice(sessions.indexOf(session), 1);
              for (const [item, cited] of sessionOf) if (cited === session) sessionOf.set(item, undefined);
            }
            if (kind === "restore" && isVoided(session)) {
              f.store.setSessionVoid({ sessionId: session, voided: false, reason: "synthetic" });
              for (const [item, cited] of sessionOf) if (cited === session) excused.add(item);
            }
            // An import's newer-wins update may point an item at another Session of its project: its own row changed.
            if (kind === "rewrite") {
              const items = [...projectOf].filter(([, owner]) => owner === project.id).map(([item]) => item);
              const item = items[pick(items.length)];
              if (item) {
                f.db
                  .prepare("UPDATE knowledge SET session_id = ? WHERE id = ?")
                  .run(session, item.slice("knowledge:".length));
                sessionOf.set(item, session);
                excused.add(item);
              }
            }
          }
          const missed = [...projectOf.keys()].filter((item) => !excused.has(item) && !seen.has(item));
          if (!ended || missed.length > 0)
            report.push(`${change} seed ${seed} pageSize ${pageSize}: ended ${ended}, ${missed.length} missed`);
        }
      }
      expect(report).toEqual([]);
      expect(changes).toBeGreaterThan(0);
    }, 60_000);
});
