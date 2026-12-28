// The edges of related work (#659), one named case each; `related-work-history.test.ts` asks the same of random histories.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { fileOf } from "../helpers/related-work-truth.js";
import { closeStore, openStore, settle, slice, type Opened } from "../helpers/session-paths-world.js";
import { isStampColumn } from "../helpers/stamp-invariant.js";

const opened: Opened[] = [];
afterEach(() => {
  for (const world of opened.splice(0)) closeStore(world);
});

const day = (n: number) => new Date(Date.UTC(2026, 0, 1 + n)).toISOString();

function world() {
  const made = openStore();
  opened.push(made);
  const { store, db } = made;
  const root = join(made.directory, "orchard");
  mkdirSync(root);
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });
  let serial = 0;
  const add = (changedFiles: string[], at = (serial += 1)): string => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `key-${(serial += 1)}`,
      title: "Synthetic",
      summary: "s",
      completedAt: day(at),
      changedFiles,
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  /** Copies of the Session `id` under other ids, written as an import would. */
  const copies = (id: string, ids: readonly string[], change: Record<string, string> = {}): void => {
    const row = { ...db.prepare("SELECT * FROM sessions WHERE id = ?").get(id)!, ...change };
    const columns = Object.keys(row).filter((column) => !isStampColumn(column)) as Array<keyof typeof row>;
    const insert = db.prepare(`INSERT INTO sessions (${columns.join()}) VALUES (${columns.map(() => "?").join()})`);
    runImmediateTransaction(db, () => {
      for (const copy of ids) {
        insert.run(...columns.map((column) => (column === "id" || column === "idempotency_key" ? copy : row[column]!)));
      }
    });
  };
  const related = (id: string) => {
    const { coverage, items } = store.getRelatedWork(id);
    return { partial: coverage.partial, ids: items.map((item) => item.id) };
  };
  return { ...made, root, add, copies, related, build: () => settle(db, SESSION_PATHS) };
}

const names = (count: number, prefix: string) => Array.from({ length: count }, (_, n) => `${prefix}${n}`);

describe("which Sessions are the first five", () => {
  it("are five others when the five nearest are all linked, from either side", () => {
    const { store, add, related, build } = world();
    const focus = add(["a.ts", "b.ts", "c.ts"]);
    const nearest = names(5, "").map(() => add(["a.ts", "b.ts", "c.ts"]));
    const others = names(6, "").map(() => add(["a.ts"]));
    build();
    expect(related(focus).ids).toEqual([...nearest].reverse());
    nearest.forEach((id, n) => {
      const [sessionId, relatedSessionId] = n % 2 === 0 ? [focus, id] : [id, focus];
      store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked: true }, "web");
    });
    expect(related(focus)).toEqual({ partial: false, ids: [...others].reverse().slice(0, 5) });
  });

  it("are found among ten thousand Sessions with the same twenty files", { timeout: 120_000 }, () => {
    const { add, copies, related, build } = world();
    const files = names(20, "src/f");
    const focus = add(files);
    const same = add(files);
    copies(same, names(10_000, "same-"));
    // Written last, so the index names it last.
    const newest = add(files, 9_000);
    build();
    expect(related(focus)).toEqual({ partial: false, ids: [newest, same, "same-0", "same-1", "same-10"] });
  });

  it("are in the order of their texts' bytes when all else is equal, as SQLite sorts them", () => {
    const { db, add, copies, related, build } = world();
    const focus = add(["a.ts"]);
    const ids = ["b", "B", "\uffee", "\u{1F333}", "\u00e9", "a"];
    copies(add(["a.ts"]), ids);
    db.prepare("DELETE FROM sessions WHERE id NOT IN (SELECT value FROM json_each(?))").run(
      JSON.stringify([focus, ...ids]),
    );
    build();
    const sorted = db
      .prepare("SELECT value AS id FROM json_each(?) ORDER BY value")
      .all(JSON.stringify(ids))
      .map(({ id }) => id);
    expect(related(focus).ids).toEqual(sorted.slice(0, 5));
    expect(related(focus).ids).not.toEqual([...ids].sort().slice(0, 5));
  });

  it("stay the same after many of the project's Sessions are voided, and so does the work", () => {
    const { db, store, add, copies, related, build } = world();
    const focus = add(["a.ts", "b.ts"]);
    const kept = names(7, "").map(() => add(["a.ts", "b.ts"]));
    build();
    const measure = () => withReadProbe(db, () => store.getRelatedWork(focus));
    const before = measure();
    expect(before.value.items.map(({ id }) => id)).toEqual([...kept].reverse().slice(0, 5));
    copies(kept[0]!, names(2_000, "void-"), { voided_at: day(50), completed_at: day(40) });
    build();
    const after = measure();
    expect(after.value).toEqual(before.value);
    expect(after.totals.rows).toBe(before.totals.rows);
    if (vmStepsAvailable()) expect(after.totals.vmSteps).toBeLessThan(before.totals.vmSteps! + 100);
    expect(related(focus).partial).toBe(false);
  });
});

describe("a file two Sessions spell apart", () => {
  const ENDS = ["/.", "//", " ", "\u00a0", ":12", ":3:4", "#L5", "x"];
  /** Every text of at most `most` of the ends, the empty one too. */
  const endings = (most: number): string[] =>
    most === 0 ? [""] : ["", ...endings(most - 1).flatMap((rest) => ENDS.map((end) => end + rest))];

  // A miss is told as "none, and that is all": the Session is not looked at, whatever its facts say (#659).
  it("is found from either side, whatever is written before and after it", { timeout: 60_000 }, () => {
    const { root, add, copies, related, build } = world();
    const source = add(["none.ts"]);
    // Few with white space first: every question looks at all of those.
    const starts: Array<[string, number]> = [
      ["", 3],
      ["Orchard/", 3],
      [`${root}/`, 3],
      [" ./", 1],
    ];
    const spellings = starts.flatMap(([start, most]) =>
      endings(most).map((end) => (file: string) => `${start}${file}${end}`),
    );
    const holding = (path: string) => ({ changed_files_json: JSON.stringify([path]) });
    spellings.forEach((spell, n) => {
      copies(source, [`plain-${n}`], holding(`src/${n}.ts`));
      copies(source, [`odd-${n}`], holding(spell(`src/${n}.ts`)));
    });
    build();
    const wrong = spellings.flatMap((spell, n) => {
      const same = fileOf(spell(`src/${n}.ts`), "Orchard", root) === `src/${n}.ts`;
      const found = [related(`plain-${n}`), related(`odd-${n}`)];
      const wanted = [`odd-${n}`, `plain-${n}`].map((id) => ({ partial: false, ids: same ? [id] : [] }));
      return isDeepStrictEqual(found, wanted) ? [] : [spell("f")];
    });
    expect(wrong).toEqual([]);
  });
});

describe("an index that is not whole", () => {
  /** What `ask` answers, and how long it took, while another connection holds the write lock. */
  function underWriteLock<T>({ directory }: Opened, ask: () => T): { answer: T; ms: number } {
    const writer = new DatabaseSync(join(directory, "w.sqlite"));
    writer.exec("BEGIN IMMEDIATE");
    try {
      const started = performance.now();
      const answer = ask();
      return { answer, ms: performance.now() - started };
    } finally {
      writer.exec("ROLLBACK");
      writer.close();
    }
  }

  it("answers at once while another connection holds the write lock, whole or behind", () => {
    const made = world();
    const { add, related, build } = made;
    const focus = add(["a.ts"]);
    const known = add(["a.ts"]);
    build();
    const whole = underWriteLock(made, () => related(focus));
    expect(whole.answer).toEqual({ partial: false, ids: [known] });
    const late = add(["a.ts"]);
    const behind = underWriteLock(made, () => related(focus));
    expect(behind.answer).toEqual({ partial: true, ids: [known] });
    // The connection waits 5 seconds for a lock it asks for.
    expect(Math.max(whole.ms, behind.ms)).toBeLessThan(1_000);
    expect(related(focus)).toEqual({ partial: false, ids: [late, known] });
  });

  it("says so while it is being built, and is whole after", () => {
    const { db, add, related, build } = world();
    const focus = add(["a.ts"]);
    const others = names(4, "").map(() => add(["a.ts"]));
    build();
    runImmediateTransaction(db, () => resetProjection(db, SESSION_PATHS));
    slice(db, SESSION_PATHS, "walk", 2);
    expect(related(focus)).toEqual({ partial: true, ids: [] });
    build();
    expect(related(focus)).toEqual({ partial: false, ids: [...others].reverse() });
  });

  it("says so when it passed a path over, and names the Sessions it holds", () => {
    const { db, add, related, build } = world();
    const focus = add(["a.ts"]);
    const other = add(["a.ts"]);
    const passed = add(["a.ts"]);
    db.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run('["x\\u0000y","a.ts"]', passed);
    build();
    expect(related(focus)).toEqual({ partial: true, ids: [passed, other] });
  });
});
