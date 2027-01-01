// Reading on in a page that was never written (#659): whatever is written between two reads, the readable Sessions are
// those shown as they are now and those the last read says are left.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SLUG = "architecture";
const HOUR = 3_600_000;
const START = Date.UTC(2026, 0, 1);
const hour = (n: number) => new Date(START + n * HOUR).toISOString();

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(START + 10_000 * HOUR);
});
afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function open() {
  const directory = makeTemporaryDirectory("wi-continued-read-");
  directories.push(directory);
  const projectRoot = join(directory, "apiary");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(join(directory, "w.sqlite"));
  stores.push(store);
  buildProjections(store);
  const db: DatabaseSync = store.databaseHandle;
  db.exec("PRAGMA synchronous = OFF");
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  return { store, db, projectRoot, projectId };
}

type World = ReturnType<typeof world>;

function world(count: number) {
  const { store, db, projectRoot, projectId } = open();
  let serial = 0;
  const finalize = (completed: number, more: Record<string, unknown> = {}): string => {
    vi.advanceTimersByTime(1);
    const saved = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${(serial += 1)}`,
      title: `Session ${serial}`,
      summary: "Fictional summary.",
      completedAt: hour(completed),
      changedFiles: [],
      verification: { status: "passed" },
      ...more,
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const ids = Array.from({ length: count }, (_, index) => finalize(index));
  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });

  /** Per Session shown, the revision it had then. */
  const shown = new Map<string, number>();
  const revisions = () =>
    new Map(
      (
        db
          .prepare(
            `SELECT id, MAX(receipt_revision, content_seq) AS changed FROM sessions
             WHERE voided_at IS NULL AND json_extract(verification_json, '$.status') <> 'in_progress'`,
          )
          .all() as Array<{ id: string; changed: number }>
      ).map(({ id, changed }) => [id, changed]),
    );
  let token: string | undefined;
  const read = () => {
    vi.advanceTimersByTime(1);
    const page = store.getKnowledgePageContext({ projectRoot, slug: SLUG, ...(token ? { cursor: token } : {}) });
    if (page.outcome !== "knowledge_page_context" || !("mode" in page)) throw new Error(JSON.stringify(page));
    token = page.reviewToken;
    const now = revisions();
    const listed = page.sessions.map(({ id }) => id);
    for (const id of listed) shown.set(id, now.get(id)!);
    return { listed, left: page.notListed?.unreadHistory ?? 0, notes: page.notListed?.notes ?? [] };
  };
  /** readable − shown as they are now, which is what a read must say is left. */
  const missing = () => [...revisions()].filter(([id, changed]) => shown.get(id) !== changed).map(([id]) => id);
  const drain = () => {
    let last = read();
    for (let reads = 1; last.left > 0; reads += 1) {
      expect(last.left).toBe(missing().length);
      if (reads > 60) throw new Error("The reads do not end.");
      last = read();
    }
    expect(missing()).toEqual([]);
  };
  const save = () => {
    vi.advanceTimersByTime(1);
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: "save",
      sections: [{ heading: "Hive", content: "Excluders go first.", sourceSessionIds: [ids.at(-1)!] }],
      reviewToken: token!,
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
    return saved;
  };
  const written = () => {
    const page = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (page.outcome !== "knowledge_page_context" || !("mode" in page)) throw new Error(page.outcome);
    return page;
  };
  const voided = (sessionId: string, state: boolean) => {
    vi.advanceTimersByTime(1);
    const result = store.setSessionVoid({ sessionId, voided: state, reason: "Fictional reason." });
    expect(result.outcome).toBe("session_void_updated");
  };
  const retime = (sessionId: string, to: number) => {
    vi.advanceTimersByTime(1);
    expect(store.updateSessionMetadata({ sessionId, completedAt: hour(to) }).outcome).toBe("updated");
  };
  return {
    store,
    db,
    projectRoot,
    projectId,
    ids,
    finalize,
    shown,
    read,
    missing,
    drain,
    save,
    written,
    voided,
    retime,
  };
}

/** The other computer's file: the same Sessions with `change` made to them there. */
function importFrom(made: World, change: (rows: Array<Record<string, unknown>>) => void): void {
  const bundle = structuredClone(made.store.exportProjectData({ projectIds: [made.projectId] })) as ProjectDataExport;
  change(bundle.tables.sessions as Array<Record<string, unknown>>);
  vi.advanceTimersByTime(1);
  importChoosing(made.store, { bundle, strategy: "newer-wins" });
}

const OLD = 3;
const AFTER = 1_000;
/** One write of every kind that moves a Session or makes it readable or not, on a Session the first read left out. */
const WRITES: Record<string, (made: World, id: string) => void> = {
  "a later completion time": ({ retime }, id) => retime(id, AFTER),
  "an earlier completion time": ({ retime }, id) => retime(id, -5),
  "a void": ({ voided }, id) => voided(id, true),
  "a permanent deletion": ({ voided, store }, id) => {
    voided(id, true);
    store.deleteSession(id);
  },
  "a verification taken back to in progress": ({ db }, id) =>
    void db.prepare('UPDATE sessions SET verification_json = \'{"status":"in_progress"}\' WHERE id = ?').run(id),
  "a changed verification": ({ store }, id) =>
    expect(
      store.updateSessionVerification(id, { status: "failed", summary: `Fictional ${Date.now()}.` }, "agent").outcome,
    ).toBe("updated"),
  "a new title": ({ store }, sessionId) =>
    expect(store.updateSessionTitle({ sessionId, title: "Another title" }).outcome).toBe("title_updated"),
  "a new Session, after the start": ({ finalize }) => void finalize(AFTER),
  "a new Session, before the start": ({ finalize }) => void finalize(1),
  "an import that moves it later": (made, id) =>
    importFrom(made, (rows) => {
      const row = rows.find((each) => each.id === id)!;
      Object.assign(row, { completed_at: hour(AFTER), updated_at: hour(20_000) });
    }),
  "an import of another Session": (made, id) =>
    importFrom(made, (rows) => {
      const row = rows.find((each) => each.id === id)!;
      rows.push({ ...row, id: "elsewhere", idempotency_key: "elsewhere", completed_at: hour(AFTER) });
    }),
};

describe("reading on in a page that was never written", () => {
  for (const [name, write] of Object.entries(WRITES)) {
    it(`readable = shown + left after ${name}`, () => {
      for (const place of ["left out", "shown", "the start"] as const) {
        const made = world(80);
        const first = made.read();
        expect(first.left).toBe(made.missing().length);
        const id = { "left out": made.ids[OLD]!, shown: first.listed[2]!, "the start": first.listed.at(-1)! }[place];
        write(made, id);
        made.drain();
      }
    });
  }

  it("readable = shown + left when a Session voided or in progress at the first read comes back", () => {
    const made = world(130);
    const back = [made.ids[OLD]!, made.ids.at(-2)!];
    for (const id of back) made.voided(id, true);
    const started = made.finalize(500, { idempotencyKey: "started", verification: { status: "in_progress" } });
    const first = made.read();
    expect(first.listed).not.toContain(started);
    for (const id of back) made.voided(id, false);
    expect(made.finalize(500, { idempotencyKey: "started" })).toBe(started);
    const second = made.read();
    expect(second.listed.slice(0, 2)).toEqual([back[1], started]);
    expect(second.left).toBe(made.missing().length);
    made.drain();
  });

  it("lists every changed one, in the order they changed, when there are more than one read holds", () => {
    const made = world(130);
    made.read();
    const moved = made.ids.slice(0, 70).reverse();
    moved.forEach((id, index) => made.retime(id, AFTER + index));
    const second = made.read();
    expect(second.listed).toEqual(moved.slice(0, second.listed.length));
    expect(second.left).toBe(made.missing().length);
    expect(second.notes).toEqual([
      expect.stringContaining(`${70 - second.listed.length} that changed since the first read`) as string,
    ]);
    made.drain();
  });

  it("answers for the first read only: what arrives between two reads is late after the save, though it was listed", () => {
    const made = world(70);
    made.read();
    const late = made.finalize(1);
    const listed: string[] = [];
    for (let page = made.read(); ; page = made.read()) {
      listed.push(...page.listed);
      if (page.left === 0) break;
    }
    expect(listed).toContain(late);
    expect(made.save().warnings).toBeUndefined();
    const { page, sessions } = made.written();
    expect(page.lateSessionCount).toBe(1);
    expect(sessions.map(({ id }) => id)).toContain(late);
  });

  it("says at the save how many it left unread, one moved in since among them", () => {
    const made = world(130);
    const first = made.read();
    // To a place the page's position passes, where no later read lists it any more.
    made.retime(made.ids[OLD]!, 128);
    expect(made.missing()).toContain(made.ids[OLD]);
    const left = made.missing().length;
    expect(first.left).toBe(left);
    expect(made.save().unreadHistory).toBe(left);
  });

  it("readable = shown + left over random writes between the reads", () => {
    const random = (seed: number) => {
      let state = seed * 48_271 + 1;
      return (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
    };
    const kinds = Object.entries(WRITES).filter(([name]) => !/import|permanent/.test(name));
    for (let seed = 1; seed <= 12; seed += 1) {
      const next = random(seed);
      const made = world(90 + next(30));
      let { left } = made.read();
      expect(left).toBe(made.missing().length);
      for (let step = 0; step < 6 && left > 0; step += 1) {
        for (let writes = next(4); writes > 0; writes -= 1) {
          const [, write] = kinds[next(kinds.length)]!;
          const candidates = made.db
            .prepare("SELECT id FROM sessions WHERE voided_at IS NULL ORDER BY completed_at, id")
            .all() as Array<{ id: string }>;
          write(made, candidates[next(candidates.length)]!.id);
        }
        ({ left } = made.read());
        expect(left, `seed ${seed}`).toBe(made.missing().length);
      }
    }
  }, 60_000);
});
