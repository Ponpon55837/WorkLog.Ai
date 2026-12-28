import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionLinkRelation } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { at, fixture } from "../helpers/repro-fixture.js";

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
});

afterEach(() => {
  vi.useRealTimers();
});

function tick(): void {
  vi.setSystemTime(Date.now() + 60_000);
}

function link(store: WorkIntelligenceStore, from: string, to: string, relation: SessionLinkRelation): void {
  tick();
  const result = store.linkSessions({ sessionId: from, relatedSessionId: to, relation, linked: true }, "web");
  if (result.outcome !== "session_link_updated") throw new Error(`Expected a link, got ${result.outcome}.`);
}

function rows(db: DatabaseSync) {
  return db.prepare("SELECT * FROM session_links ORDER BY id").all();
}

/** A project with a finished Session and one that is still open; `finish` saves the open one again. */
function openWork() {
  const f = fixture();
  const owner = f.project("work");
  const other = f.finalize(owner, "other", { completedAt: at(1), files: ["src/other.ts"] });
  const save = (
    status: "in_progress" | "passed",
    named: { parentSessionId?: string; relatedSessionIds?: string[] } = {},
  ) => {
    tick();
    const result = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: "open",
      title: "Open",
      summary: status === "in_progress" ? "Started." : "Finished.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/open.ts"],
      verification: { status },
      ...named,
    });
    if (result.outcome !== "finalized") throw new Error(`Expected a saved Session, got ${result.outcome}.`);
    return result;
  };
  return { f, owner, other, save };
}

describe("a link a person set", () => {
  it("keeps its relation when the Session is finalized again with the parent it named before", () => {
    const { f, other, save } = openWork();
    const open = save("in_progress", { parentSessionId: other }).session.id;
    link(f.store, open, other, "related");
    const decided = rows(f.db);

    save("passed", { parentSessionId: other });

    expect(rows(f.db)).toEqual(decided);
    expect(f.store.getSessionDetail(open)?.links.items).toMatchObject([{ sessionId: other, relation: "related" }]);
  });

  it("stays the pair's one link when a finalize names the pair from the other side", () => {
    const { f, other, save } = openWork();
    const open = save("in_progress").session.id;
    link(f.store, other, open, "continues");
    const decided = rows(f.db);

    save("passed", { relatedSessionIds: [other] });

    expect(rows(f.db)).toEqual(decided);
    expect(f.store.getSessionDetail(open)?.links.items).toMatchObject([{ sessionId: other, relation: "continued_by" }]);
  });
});
