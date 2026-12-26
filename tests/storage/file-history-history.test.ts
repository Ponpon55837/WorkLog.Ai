// Random histories over the product's writers, read with the path tables stopped in each of their states (#659): a read
// that says complete is the facts computed plainly, a read of unreadable tables lists nothing, and any page lists only
// live Sessions of its project.
import { describe, expect, it } from "vitest";
import type { FileHistoryEntry, FileHistoryQuery } from "../../packages/core/src/index.js";
import { all, run } from "../helpers/projector-toy.js";
import { truthOf, world, type Truth, type World } from "../helpers/file-history-world.js";

/** The steps of one run; `FILE_HISTORY_STEPS` and `FILE_HISTORY_SEED` replay or lengthen it on a developer's machine. */
const STEPS = Number(process.env.FILE_HISTORY_STEPS ?? 1_200);
const SEED = Number(process.env.FILE_HISTORY_SEED ?? 1);

const NAMES = ["a.ts", "A.ts", "src/b.ts", "SRC/b.ts", "caf\u00e9.ts", "cafe\u0301.ts", "a.ts:12"];
const STATUSES = ["passed", "failed", "not_run", "in_progress"] as const;
const keyOf = (path: string): string => path.normalize("NFC").toLowerCase().normalize("NFC");

/** Park and Miller: the same history for the same seed. */
function random(seed: number): (n: number) => number {
  let state = (Math.imul(seed + 1, 2_654_435_761) >>> 0) % 2_147_483_647 || 1;
  return (n) => (state = Number((BigInt(state) * 48_271n) % 2_147_483_647n)) % n;
}

function history(seed: number, steps: number, bits: 3 | 48) {
  const next = random(seed);
  const pick = <T>(list: readonly T[]): T => list[next(list.length)]!;
  const w: World = world(bits);
  const projects = ["p", "q"].map((name) => w.addProject(name));
  const seen: Record<string, number> = {};
  let serial = 0;
  const count = (name: string) => (seen[name] = (seen[name] ?? 0) + 1);
  const session = (where = "1"): string | undefined => {
    const ids = all<{ id: string }>(w.db, `SELECT id FROM sessions WHERE ${where} ORDER BY idempotency_key`);
    return ids.length > 0 ? pick(ids).id : undefined;
  };
  const files = () => [
    ...Array.from({ length: next(3) }, () => pick(NAMES)),
    ...Array.from({ length: next(10) === 0 ? 21 : 0 }, (_, i) => `wide/${i}.ts`),
  ];
  const changes = () =>
    next(3) === 0 ? [{ path: pick(NAMES), previousPath: pick(NAMES), status: "renamed" as const }] : [];
  const instant = () => new Date(Date.UTC(2026, 0, 1 + next(5), 12)).toISOString();
  const write = () => {
    const kind = next(12);
    if (kind < 5) {
      serial += 1;
      w.store.finalizeSession({
        projectRoot: pick(projects).root,
        idempotencyKey: `k${serial}`,
        title: `Session ${serial}`,
        summary: "Synthetic.",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: next(3) === 0 ? ["Keep it."] : [],
          verification: [],
          nextSteps: next(3) === 0 ? [`Open ${serial}`] : [],
        },
        completedAt: instant(),
        changedFiles: files(),
        changedFileChanges: changes(),
        verification: { status: pick(STATUSES) },
      });
      return;
    }
    const id = session();
    if (id === undefined) return;
    if (kind === 5)
      w.store.updateSessionMetadata({
        sessionId: id,
        changedFiles: files(),
        changedFilesMode: pick(["replace", "merge"] as const),
        changedFileChanges: changes(),
      });
    else if (kind === 6) w.store.updateSessionMetadata({ sessionId: id, completedAt: instant() });
    else if (kind === 7) w.store.updateSessionVerification(id, { status: pick(STATUSES) });
    else if (kind === 8 || kind === 9) w.store.setSessionVoid({ sessionId: id, voided: kind === 8, reason: "x" });
    else if (kind === 10) {
      const voided = session("voided_at IS NOT NULL");
      if (voided) w.store.deleteSession(voided);
    } else {
      // A row no writer makes today, as an older database may hold; here it is mended sooner than made.
      const bad = session("changed_files_json = '['");
      if (bad) run(w.db, "UPDATE sessions SET changed_files_json = '[\"a.ts\"]' WHERE id = ?", bad);
      else if (next(2) === 0) run(w.db, "UPDATE sessions SET changed_files_json = '[' WHERE id = ?", id);
    }
  };

  /** One input and the match its answer is about, chosen as the read is documented to. */
  const input = (projectId: string, mode: "key" | "exact") => {
    const path = pick([...NAMES, "src/b.ts:7", "p/a.ts", "never.ts"]);
    if (mode === "exact") return { path, match: path };
    const noLine = path.replace(/:\d+$/, "");
    const name = projects.find((each) => each.id === projectId)!.name;
    const forms = [path, path, noLine].flatMap((form) => [form, form.replace(new RegExp(`^${name}/`), "")]);
    const matches = forms.map(keyOf);
    return {
      path,
      match: matches.find((match) => truthOf(w.db, projectId, mode, match).members.length > 0) ?? matches[0]!,
    };
  };

  const checkFirst = (file: FileHistoryEntry, truth: Truth, limit: number) => {
    const listed = truth.members.slice(0, limit);
    const late = truth.members.slice(limit).filter((each) => each.status === "failed" || each.status === "not_run");
    expect(file.totals).toMatchObject({
      sessions: truth.members.length,
      verification: truth.verification,
      withDecisions: truth.withDecisions,
      pendingItems: truth.pendingItems,
      broadChanges: truth.broadChanges,
    });
    expect(file.recent.items.map((each) => each.id)).toEqual(listed.map((each) => each.id));
    expect(file.spellings ?? []).toEqual(truth.spellings);
    if (truth.spellings.length > 0) count("spellings");
    if ([...file.recent.items, ...file.attention].some((item) => item.renamedFrom)) count("hints");
    for (const item of [...file.recent.items, ...file.attention]) {
      expect(item.renamedFrom, "rename hint").toEqual(truth.hints.get(item.id!));
    }
    expect(file.attention.map((each) => each.id)).toEqual(late.slice(0, 3).map((each) => each.id));
    expect(file.omitted).toEqual({
      older: truth.members.length - listed.length,
      attention: late.length - Math.min(late.length, 3),
    });
  };

  const read = () => {
    const state = pick(["current", "current", "current", "behind", "rebuilding", "newer"] as const);
    if (state === "current") w.settle();
    if (state === "rebuilding")
      run(w.db, "INSERT OR IGNORE INTO projection_walks VALUES ('session_paths', '', '', NULL)");
    if (state === "newer") run(w.db, "UPDATE projection_state SET version = version + 1");
    const project = pick(projects);
    const mode = pick(["key", "exact"] as const);
    const { path, match } = input(project.id, mode);
    const limit = 1 + next(4);
    const query: FileHistoryQuery = { projectRoot: project.root, paths: [path], match: mode, limit };
    const result = w.read(query);
    if (result.outcome !== "file_history") throw new Error(result.outcome);
    const live = new Set(
      all<{ id: string }>(w.db, "SELECT id FROM sessions WHERE project_id = ? AND voided_at IS NULL", project.id).map(
        (row) => row.id,
      ),
    );
    if (state === "rebuilding" || state === "newer") {
      expect(result.files).toEqual([]);
      expect(result.completeness.state).toBe("pending");
      count(state);
    } else {
      const file = result.files[0]!;
      for (const item of [...file.recent.items, ...file.attention]) expect(live.has(item.id!)).toBe(true);
      const complete = result.completeness.state === "complete";
      // Current tables answer with the facts, whether or not some Session was passed over.
      if (state === "current") {
        const truth = truthOf(w.db, project.id, mode, match);
        expect(complete).toBe(truth.complete);
        checkFirst(file, truth, limit);
        // The pages after the first, to the end.
        const listed = file.recent.items.map((each) => each.id);
        let completeness = file.recent.completeness;
        while ("nextCursor" in completeness && completeness.nextCursor !== undefined) {
          const page = w.read({ ...query, cursor: completeness.nextCursor });
          if (page.outcome !== "file_history_page") throw new Error(page.outcome);
          listed.push(...page.items.map((each) => each.id));
          completeness = page.completeness;
        }
        expect(listed).toEqual(truth.members.map((each) => each.id));
      }
      count(result.completeness.state === "pending" ? result.completeness.reason : "complete");
    }
    if (state === "rebuilding") run(w.db, "DELETE FROM projection_walks WHERE entity_type = ''");
    if (state === "newer") run(w.db, "UPDATE projection_state SET version = version - 1");
  };

  try {
    for (let step = 0; step < steps; step += 1) {
      write();
      if (next(3) === 0) read();
    }
  } finally {
    w.close();
  }
  return seen;
}

describe("file history over random histories", () => {
  it.each([48, 3] as const)(
    "history: a complete answer is the facts, with a %i-bit hash",
    { timeout: 120_000 },
    (bits) => {
      const seen = history(SEED, STEPS / 2, bits);
      console.log(`file history reads by state: ${JSON.stringify(seen)}`);
      for (const state of ["complete", "behind", "rebuilding", "newer", "skipped", "spellings", "hints"])
        expect(seen[state] ?? 0, state).toBeGreaterThan(0);
    },
  );
});
