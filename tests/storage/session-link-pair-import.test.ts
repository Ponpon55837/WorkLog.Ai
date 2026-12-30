import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  joinVersions,
  type ProjectDataImportStrategy,
  type SessionLinkRelation,
} from "../../packages/core/src/index.js";
import type { LinkRow } from "../../packages/storage/src/session-link-merge.js";
import { everyProject } from "../helpers/every-project.js";
import { IMPORT_PATHS, importThrough, type ImportPath } from "../helpers/import-paths.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";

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

function links(f: Fixture): Array<LinkRow & { walk_seq: number; vv: string }> {
  return f.db.prepare("SELECT * FROM session_links ORDER BY id").all() as ReturnType<typeof links>;
}

/** The rows without this computer's own stamp and without the counts of changes. */
const portable = (f: Fixture) => links(f).map(({ walk_seq: _own, vv: _counts, ...row }) => row);

function decide(f: Fixture, from: string, to: string, relation: SessionLinkRelation): void {
  tick();
  const result = f.store.linkSessions({ sessionId: from, relatedSessionId: to, relation, linked: true }, "web");
  if (result.outcome !== "session_link_updated") throw new Error(`Expected a link, got ${result.outcome}.`);
}

/** Two computers with the same two Sessions of one project, and no link yet. */
function twoComputers(path: ImportPath = "bundle") {
  const a = fixture();
  const b = fixture();
  const owner = a.project("shared");
  const one = a.finalize(owner, "one", { completedAt: at(1), files: ["src/one.ts"] });
  const two = a.finalize(owner, "two", { completedAt: at(2), files: ["src/two.ts"] });
  const third = a.finalize(owner, "third", { completedAt: at(3), files: ["src/third.ts"] });
  const file = (from: Fixture) => from.store.exportProjectData(everyProject(from.store));
  const send = (
    from: Fixture,
    to: Fixture,
    strategy: ProjectDataImportStrategy = "newer-wins",
    bundle = file(from),
  ) => {
    tick();
    return importThrough(path, to.store, bundle, { strategy });
  };
  send(a, b);
  b.store.updateProject(owner.id, { status: "tracked" });
  /** The link a finalize makes: a new Session names its parent. */
  const finalizeWithParent = (f: Fixture, key: string, parentSessionId: string) => {
    tick();
    const result = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: key,
      title: key,
      summary: `${key}.`,
      parentSessionId,
      verification: { status: "passed" },
      changedFiles: [`src/${key}.ts`],
    });
    if (result.outcome !== "finalized") throw new Error(`Expected a saved Session, got ${result.outcome}.`);
    return result.session.id;
  };
  /** A start record that names `one` as related, on `from`; `carry` brings it to `to`, which finishes it naming a parent. */
  const startThenFinalize = (from: Fixture, to: Fixture, carry: () => unknown, parentSessionId: string) => {
    const work = { title: "child", summary: "Fictional.", projectRoot: owner.root };
    const start = from.store.finalizeSession({
      ...work,
      idempotencyKey: "child",
      relatedSessionIds: [parentSessionId],
      verification: { status: "in_progress" },
    });
    if (start.outcome !== "finalized") throw new Error(start.outcome);
    carry();
    tick();
    const { idempotencyKey } = to.store.getSessionById(start.session.id)!;
    const done = to.store.finalizeSession({
      ...work,
      idempotencyKey,
      parentSessionId,
      verification: { status: "passed" },
    });
    expect(done.outcome).toBe("finalized");
    return start.session.id;
  };
  return { a, b, owner, one, two, third, send, file, finalizeWithParent, startThenFinalize };
}

describe.each(IMPORT_PATHS)("importing the link of a pair that has one here (%s path)", (path) => {
  it.each(["a first", "b first"])("tells of two decisions made without knowing each other, %s", (order) => {
    const { a, b, one, two, send } = twoComputers(path);
    decide(a, one, two, "continues");
    decide(b, two, one, "related");
    const [onA, onB] = [links(a), links(b)];

    const [first, second] = order === "a first" ? [a, b] : [b, a];
    for (const [from, to, newer] of [
      [first, second],
      [second, first],
      [first, second],
    ].map(([from, to]) => [from!, to!, to === a ? "file" : "local"] as const)) {
      const result = send(from, to);
      expect(result.changed).toBe(false);
      expect(result.asked).toMatchObject([{ table: "session_links", origin: "order_unknown", newer }]);
    }
    expect([links(a), links(b)]).toEqual([onA, onB]);

    // The next decision made here knows only what is here, so it settles nothing alone.
    decide(a, one, two, "related");
    expect(send(a, b).asked).toMatchObject([{ table: "session_links" }]);
    expect(links(b)).toEqual(onB);
  });

  it.each(["a first", "b first"])("leaves both computers with the decision made knowing the other, %s", (order) => {
    const { a, b, one, two, send } = twoComputers(path);
    decide(a, one, two, "continues");
    send(a, b);
    decide(b, two, one, "related");
    // A clock that ran ahead made the replaced decision the later one.
    a.db.prepare("UPDATE session_links SET changed_at = ?").run("2031-01-01T00:00:00.000Z");
    const decision = links(b).map(({ walk_seq: _own, ...row }) => row);

    const [first, second] = order === "a first" ? [a, b] : [b, a];
    send(first, second);
    send(second, first);
    expect(send(first, second).changed).toBe(false);
    for (const f of [a, b]) expect(links(f).map(({ walk_seq: _own, ...row }) => row)).toEqual(decision);
  });

  it("tells of two decisions whose file has no counts, and takes one over an automatic link", () => {
    const { a, b, one, two, send, file, finalizeWithParent } = twoComputers(path);
    const child = finalizeWithParent(a, "child", one);
    send(a, b);
    decide(a, one, two, "continues");
    decide(b, two, one, "related");
    decide(b, one, child, "related");
    const old = file(b);
    for (const rows of Object.values(old.tables)) for (const row of rows) delete row.vv;
    const [pair] = links(a).filter(({ related_session_id: other }) => other === two);

    const result = send(b, a, "newer-wins", old);

    expect(result.asked).toMatchObject([
      { table: "session_links", origin: "order_unknown", id: links(b).find((row) => row.session_id === two)!.id },
    ]);
    expect(links(a).find(({ id }) => id === pair!.id)).toEqual(pair);
    expect(portable(a).filter(({ id }) => id !== pair!.id)).toEqual(
      portable(b).filter(({ session_id: from }) => from !== two),
    );
    expect(send(b, a, "newer-wins", old).changed).toBe(false);
  });

  it("keeps an earlier decision over a link a finalize made later, both ways", () => {
    const { a, b, one, send, finalizeWithParent } = twoComputers(path);
    const child = finalizeWithParent(a, "child", one);
    send(a, b);
    decide(b, one, child, "related");
    const [decision] = portable(b);
    // As if this computer had made its automatic link only now.
    a.db.prepare("UPDATE session_links SET created_at = ?").run("2031-01-01T00:00:00.000Z");

    expect(send(a, b)).toMatchObject({ changed: false });
    send(b, a);

    expect(portable(a)).toEqual([decision]);
    expect(portable(b)).toEqual([decision]);
  });

  it.each(["a first", "b first"])("leaves both computers with the automatic link that says more, %s", (order) => {
    const { a, b, one, send, startThenFinalize } = twoComputers(path);
    const child = startThenFinalize(a, b, () => send(a, b), one);
    const [first, second] = order === "a first" ? [a, b] : [b, a];
    if (order === "b first") {
      expect(send(b, a, "merge").conflictGroups).toContainEqual(
        expect.objectContaining({ table: "session_links", category: "newer_content" }),
      );
    }
    send(first, second);
    send(second, first);
    send(first, second);
    expect(portable(a)).toMatchObject([{ relation: "continues", session_id: child, changed_at: null }]);
    expect(portable(a)).toEqual(portable(b));
    expect(send(second, first).changed).toBe(false);
  });

  // The decision says what the automatic link said, and its file has no counts: taking it is a change made here.
  it("keeps a person's decision from an old file against what a finalize elsewhere says later", () => {
    const { a, b, owner, one, send, file, startThenFinalize } = twoComputers(path);
    const c = fixture();
    const child = startThenFinalize(
      a,
      c,
      () => {
        send(a, b);
        send(a, c);
        c.store.updateProject(owner.id, { status: "tracked" });
      },
      one,
    );
    decide(b, child, one, "related");
    const old = file(b);
    for (const rows of Object.values(old.tables)) for (const row of rows) delete row.vv;
    send(b, a, "newer-wins", old);
    const decided = portable(a);
    expect(decided).toEqual(portable(b));
    expect(portable(c)).toMatchObject([{ relation: "continues", changed_at: null }]);

    send(c, a);
    send(a, c);
    expect([portable(a), portable(c)]).toEqual([decided, decided]);
  });

  it("turns the row around in its place, and every reader follows", () => {
    const { a, b, one, two, send } = twoComputers(path);
    decide(a, one, two, "continues");
    const before = links(a)[0]!;
    send(a, b);
    decide(b, two, one, "continues");

    const result = send(b, a);

    expect(result.updates).toMatchObject({ session_links: 1 });
    // Its place in the links of a Session is the row's, whichever row it holds.
    expect(links(a)).toEqual([
      { ...links(b)[0]!, walk_seq: before.walk_seq, vv: joinVersions(before.vv, links(b)[0]!.vv) },
    ]);
    expect(a.store.getSessionDetail(two)?.links.items).toMatchObject([{ sessionId: one, relation: "continues" }]);
    expect(a.store.getSessionDetail(one)?.links.items).toMatchObject([{ sessionId: two, relation: "continued_by" }]);
  });

  it("lets a change made here win over an imported one that a faster clock dated later", () => {
    const { a, b, one, two, send } = twoComputers(path);
    const now = Date.now();
    vi.setSystemTime(now + 3_600_000);
    decide(b, one, two, "related");
    const file = b.store.exportProjectData(everyProject(b.store));
    vi.setSystemTime(now);
    send(b, a, "newer-wins", file);

    decide(a, one, two, "continues");
    expect(portable(a)).toMatchObject([{ relation: "continues" }]);
    send(a, b);

    expect(portable(b)).toEqual(portable(a));
  });

  it("takes no newer relation under a merge, and reports it", () => {
    const { a, b, one, two, send } = twoComputers(path);
    decide(a, one, two, "continues");
    decide(b, two, one, "related");
    const before = links(a);

    const result = send(b, a, "merge");

    expect(result.asked).toMatchObject([{ table: "session_links", origin: "order_unknown" }]);
    expect(links(a)).toEqual(before);
  });

  // What the user guide says of "add only": the first file imported decides the link of a pair.
  it.each<[ProjectDataImportStrategy, SessionLinkRelation, SessionLinkRelation]>([
    ["merge", "continues", "related"],
    ["newer-wins", "related", "related"],
  ])("brings two versions of a link in one order or the other: %s", (strategy, olderFirst, newerFirst) => {
    const { a, b, one, two, send, file } = twoComputers(path);
    const nothing = file(a);
    decide(a, one, two, "continues");
    const older = file(a);
    send(a, b);
    decide(b, two, one, "related");
    const newer = file(b);
    const importing = (order: Array<typeof older>) => {
      const c = fixture();
      send(a, c, strategy, nothing);
      for (const bundle of order) send(a, c, strategy, bundle);
      return links(c).map(({ relation }) => relation);
    };

    expect(importing([older, newer])).toEqual([olderFirst]);
    expect(importing([newer, older])).toEqual([newerFirst]);
  });

  it("reads the same link of another computer as the same, under a merge", () => {
    const { a, b, one, two, send } = twoComputers(path);
    decide(a, one, two, "continues");
    decide(b, one, two, "continues");
    const before = portable(a);

    const result = send(b, a, "merge");

    expect(result.conflicts.session_links ?? 0).toBe(0);
    expect(portable(a)).toEqual(before);
  });

  it("reads a file of the last release: what the web made there is a decision, and a pair has one link", () => {
    const { a, b, one, two, third, send, file } = twoComputers(path);
    decide(a, one, two, "related");
    decide(a, one, third, "continues");
    const old = file(a);
    old.formatVersion = 1;
    for (const row of old.tables.session_links) {
      delete row.removed_at;
      delete row.changed_at;
    }
    const pair = old.tables.session_links.find((row) => row.related_session_id === two)!;
    old.tables.session_links.push({
      ...pair,
      id: "other-way",
      session_id: two,
      related_session_id: one,
      relation: "continues",
      source: "agent",
      created_at: "2031-01-01T00:00:00.000Z",
    });

    send(a, b, "newer-wins", old);

    expect(portable(b)).toEqual(portable(a));
    expect(send(a, b, "newer-wins", old).changed).toBe(false);
  });

  it("does not move a link of this computer to another pair that has its ID", () => {
    const { a, b, one, two, third, send, file } = twoComputers(path);
    decide(a, one, two, "related");
    const before = links(a);
    decide(b, one, third, "related");
    const bundle = file(b);
    bundle.tables.session_links[0]!.id = before[0]!.id;

    const result = send(b, a, "newer-wins", bundle);

    expect(result.conflicts).toMatchObject({ session_links: 1 });
    expect(links(a)).toEqual(before);
  });
});
