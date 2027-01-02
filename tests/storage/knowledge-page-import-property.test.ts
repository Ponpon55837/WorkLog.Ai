import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageContext, ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import {
  atOrBefore,
  candidateUnder,
  parseBasis,
  readPageBasis,
  sessionFiles,
} from "../../packages/storage/src/knowledge-page-progress.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "../helpers/import-choices.js";
import { idsFrom } from "../helpers/seeded-ids.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// The order of two Sessions of one instant is the order of their IDs, so the IDs of a run come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const SLUG = "architecture";
const FILES = ["src/a.ts", "src/b.ts", "src/c.ts", "src/d.ts"];
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function random(seed: number) {
  let state = seed;
  const next = () => {
    state = (state * 48271) % 2147483647;
    return state / 2147483647;
  };
  const below = (count: number) => Math.floor(next() * count);
  const pick = <T>(items: readonly T[]) => items[below(items.length)]!;
  return { next, below, pick };
}

interface Machine {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  /** What someone listed for the page here or on a machine whose file came in, and the history no one read. */
  known: Set<string>;
  /** Proven to have finished before what the page's content covers, so that it may have been passed without a word. */
  older: Set<string>;
  /** Told as new work after the step before, and still to be seen. */
  due: Set<string>;
  requests: Requests;
}

/** The update requests this machine made or was brought, and those of them it knows an answer had seen. */
interface Requests {
  asked: Set<string>;
  answered: Set<string>;
}

interface Carried {
  bundle: ProjectDataExport;
  known: string[];
  older: string[];
  requests: Requests;
}

interface Row {
  version: number;
  c: string | null;
  i: string | null;
  r: number;
  w: string | null;
  s: string;
}

function run(seed: number, machineCount: number, steps: number) {
  const rng = random(seed);
  idsFrom(random(seed).next);
  const root = makeTemporaryDirectory("wi-import-property-");
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
  const tick = () => vi.advanceTimersByTime(1000);
  let counter = 0;
  const open = (from?: Carried): Machine => {
    const store = new WorkIntelligenceStore(join(root, `${(counter += 1)}.db`));
    stores.push(store);
    const db = (store as unknown as { db: DatabaseSync }).db;
    if (from) store.importProjectData({ bundle: from.bundle });
    else store.addProject("Apiary", projectRoot);
    const { id } = db.prepare("SELECT id FROM projects").get() as { id: string };
    store.updateProject(id, { status: "tracked" });
    const requests = { asked: new Set(from?.requests.asked), answered: new Set(from?.requests.answered) };
    return { store, db, known: new Set(from?.known), older: new Set(from?.older), due: new Set(), requests };
  };
  const projectId = (machine: Machine) => (machine.db.prepare("SELECT id FROM projects").get() as { id: string }).id;
  const sessions = (machine: Machine) =>
    machine.db
      .prepare(
        `SELECT id, completed_at, receipt_revision AS e, changed_files_json, changed_files_confirmed
         FROM sessions WHERE voided_at IS NULL ORDER BY completed_at, id`,
      )
      .all() as Array<{
      id: string;
      completed_at: string;
      e: number;
      changed_files_json: string;
      changed_files_confirmed: number;
    }>;
  const someFiles = () => FILES.filter(() => rng.next() < 0.3);
  const anyInstant = () => new Date(Date.UTC(2030, 0, 1, rng.below(12), rng.below(3))).toISOString();
  const finalize = (machine: Machine, completedAt = anyInstant()) => {
    tick();
    machine.store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${(counter += 1)}`,
      title: `Session ${counter}`,
      summary: "Synthetic.",
      ...(rng.next() < 0.85 ? { changedFiles: someFiles() } : {}),
      completedAt,
      verification: { status: "passed" },
    });
    tick();
  };
  const waiting = (machine: Machine) =>
    (
      machine.db.prepare("SELECT id FROM knowledge_page_update_requests WHERE answered_by IS NULL").all() as {
        id: string;
      }[]
    ).map(({ id }) => id);
  const request = (machine: Machine) => {
    const before = new Set(waiting(machine));
    machine.store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
    for (const id of waiting(machine)) if (!before.has(id)) machine.requests.asked.add(id);
  };
  /**
   * Runs the write that follows a read: it answers what waited at the read, and not what is asked in between. The
   * script's own order says which is which, not the token.
   */
  const answering = (machine: Machine, write: () => { outcome: string }) => {
    const { asked, answered } = machine.requests;
    const seen = [...asked].filter((id) => !answered.has(id));
    if (rng.next() < 0.3) request(machine);
    const { outcome } = write();
    if (outcome !== "knowledge_page_saved" && outcome !== "knowledge_page_checked") return;
    // A read shows the oldest 10; a run asks for fewer.
    expect(seen.length).toBeLessThanOrEqual(10);
    for (const id of seen) answered.add(id);
  };
  const read = (machine: Machine): KnowledgePageContext | undefined => {
    tick();
    const result = machine.store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context") return undefined;
    const context = result as KnowledgePageContext;
    for (const { id } of context.sessions ?? []) machine.known.add(id);
    return context;
  };
  const mark = (machine: Machine) => {
    const context = read(machine);
    if (!context) return;
    tick();
    const through = context.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
    answering(machine, () =>
      machine.store.markKnowledgePageChecked({
        projectRoot,
        slug: SLUG,
        reviewToken: context.reviewToken,
        ...(through ? { throughSessionId: through } : {}),
      }),
    );
  };
  const rows = (machine: Machine) =>
    machine.db
      .prepare(
        `SELECT version, covered_through_completed_at AS c, covered_through_session_id AS i,
           checked_through_session_id AS k, reviewed_through_revision AS r, review_basis_json AS w,
           sections_json AS s FROM knowledge_pages`,
      )
      .all() as unknown as Row[];
  /** The Sessions the page's progress has passed, with whether each can matter under the stored basis. */
  const passedBy = (machine: Machine) => {
    const page = rows(machine)[0];
    const basis = parseBasis(page?.w ?? null);
    if (!page || page.version === 0 || !basis || page.c === null) return [];
    const candidate = candidateUnder(basis);
    const position = { completedAt: page.c, ...(page.i === null ? {} : { id: page.i }) };
    return sessions(machine)
      .filter(
        (session) => atOrBefore({ completedAt: session.completed_at, id: session.id }, position) && session.e <= page.r,
      )
      .map((session) => ({
        id: session.id,
        history: basis.h !== undefined && session.e <= basis.h,
        matters: candidate(session.id, sessionFiles(session)).possible,
      }));
  };
  /** At or before the position and unrelated under the stored basis, or under the basis the sections give now. */
  const judgedUnrelated = (machine: Machine) => {
    const page = rows(machine)[0];
    if (!page || page.version === 0 || page.c === null) return [];
    const sections = JSON.parse(page.s) as Array<{ sourceSessionIds: string[] }>;
    const now = candidateUnder(readPageBasis(machine.db, projectId(machine), sections).basis);
    const position = { completedAt: page.c, ...(page.i === null ? {} : { id: page.i }) };
    const before = sessions(machine).filter(
      (session) =>
        atOrBefore({ completedAt: session.completed_at, id: session.id }, position) &&
        !now(session.id, sessionFiles(session)).possible,
    );
    return [...before.map(({ id }) => id), ...passedBy(machine).flatMap(({ id, matters }) => (matters ? [] : [id]))];
  };
  /**
   * The work no one has seen that finished at or after the instant of the position, from the script's own record of who
   * saw what: nothing shows that it came before the position, whatever its id and whatever it shares with a source. What
   * was due once stays due until someone sees it or content that covers a later time is taken.
   */
  const unseen = (machine: Machine) => {
    const page = rows(machine)[0];
    if (!page || page.version === 0 || page.c === null) return [];
    const { known, older, due } = machine;
    return sessions(machine).filter(
      ({ id, completed_at }) => (completed_at >= page.c! || due.has(id)) && !known.has(id) && !older.has(id),
    );
  };
  const olderSessions = (machine: Machine) => {
    const instant = rows(machine)[0]?.c ?? "";
    return sessions(machine).filter(({ id, completed_at }) => completed_at < instant && !machine.due.has(id));
  };
  const olderThanPosition = (machine: Machine) => olderSessions(machine).map(({ id }) => id);
  /** The page's count holds at least the unseen work, and a read names it. A request makes a read list other work. */
  const checkUnseen = (machine: Machine, label: string) => {
    const page = rows(machine)[0];
    const due = unseen(machine).map(({ id }) => id);
    machine.due = new Set(due);
    for (const { id, e } of olderSessions(machine)) if (e <= page!.r) machine.older.add(id);
    if (due.length === 0) return;
    const pages = machine.store.listKnowledgePages({ projectRoot });
    if (pages.outcome !== "knowledge_pages") throw new Error(pages.outcome);
    expect(pages.items[0]!.newSessionCount, `${label}: the count of new work`).toBeGreaterThanOrEqual(due.length);
    if (waiting(machine).length > 0) return;
    const context = machine.store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
    const named = (context as KnowledgePageContext).sessions.map(({ id }) => id);
    expect(named, `${label}: new work no one saw`).toEqual(expect.arrayContaining(due));
  };
  /** I_W: whatever the progress passed was listed, is history before W, or cannot matter under W. */
  const check = (machine: Machine, label: string) => {
    const unlisted = passedBy(machine).filter(
      ({ id, history, matters }) => matters && !history && !machine.known.has(id),
    );
    expect(
      unlisted.map(({ id }) => id),
      `${label}: passed without being listed`,
    ).toEqual([]);
    checkUnseen(machine, label);
    const { asked, answered } = machine.requests;
    expect(waiting(machine).sort(), `${label}: the requests that wait`).toEqual(
      [...asked].filter((id) => !answered.has(id)).sort(),
    );
  };

  const save = (machine: Machine) => {
    const all = sessions(machine);
    const context = read(machine);
    if (!context || all.length === 0) return;
    tick();
    const sources = Array.from({ length: 1 + rng.below(2) }, () => rng.pick(all).id);
    // Whoever cites a Session has seen it. And the documented limit: what was passed as unrelated does not come back
    // because the citations change.
    for (const id of sources) machine.known.add(id);
    for (const id of judgedUnrelated(machine)) machine.known.add(id);
    answering(machine, () =>
      machine.store.saveKnowledgePage({
        projectRoot,
        slug: SLUG,
        idempotencyKey: `save-${(counter += 1)}`,
        reviewToken: context.reviewToken,
        sections: sources.map((source, index) => ({
          heading: `H${index}`,
          content: `Rule ${counter}.`,
          sourceSessionIds: [source],
        })),
      }),
    );
  };
  const carry = (machine: Machine): Carried => {
    tick();
    const bundle = machine.store.exportProjectData({ projectIds: [projectId(machine)] });
    const known = [...machine.known];
    // What the page counts as older unrelated work crosses as passed, whether or not its revision got past it.
    const older = [...machine.older, ...olderThanPosition(machine)];
    const requests = { asked: new Set(machine.requests.asked), answered: new Set(machine.requests.answered) };
    if (rng.next() < 0.8)
      return { bundle: JSON.parse(JSON.stringify(bundle)) as ProjectDataExport, known, older, requests };
    // The documented limit: no one can tell from an earlier schema's file what its machine still had pending.
    const old = { ...JSON.parse(JSON.stringify(bundle)), schemaVersion: 71 } as ProjectDataExport;
    // An earlier schema has no request rows, and no page of this file waits.
    delete (old.tables as Partial<ProjectDataExport["tables"]>).knowledge_page_update_requests;
    return {
      bundle: old,
      known: [...known, ...sessions(machine).map(({ id }) => id)],
      older,
      requests: { asked: new Set(), answered: new Set() },
    };
  };
  const revision = (machine: Machine) =>
    (machine.db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r;
  const take = (machine: Machine, file: Carried, strategy: "merge" | "newer-wins") => {
    tick();
    const before = rows(machine)[0]?.version;
    importChoosing(machine.store, { bundle: file.bundle, strategy });
    // Content taken from the file covers everything before the file's position.
    const covered = file.bundle.tables.knowledge_pages[0]?.covered_through_completed_at;
    if (rows(machine)[0]?.version !== before && covered) {
      for (const { id, completed_at } of sessions(machine)) if (completed_at < String(covered)) machine.older.add(id);
    }
    for (const id of file.known) machine.known.add(id);
    for (const id of file.older) machine.older.add(id);
    for (const id of file.requests.asked) machine.requests.asked.add(id);
    for (const id of file.requests.answered) machine.requests.answered.add(id);
  };
  const load = (machine: Machine, file: Carried, strategy: "merge" | "newer-wins", label: string) => {
    take(machine, file, strategy);
    const before = [rows(machine), revision(machine)];
    tick();
    importChoosing(machine.store, { bundle: file.bundle, strategy });
    expect([rows(machine), revision(machine)], `${label}: the second import writes`).toEqual(before);
  };
  const first = open();
  for (let index = 0; index < 3; index += 1) finalize(first);
  request(first);
  save(first);
  mark(first);
  const machines = [first, ...Array.from({ length: machineCount - 1 }, () => open(carry(first)))];
  const files: Carried[] = [];
  const counts = { adopted: 0, moved: 0, asked: 0, met: 0 };

  const bring = (machine: Machine, file: Carried, strategy: "merge" | "newer-wins", label: string) => {
    check(machine, `${label}, before the file`);
    const before = rows(machine)[0];
    const [theirs] = file.bundle.tables.knowledge_pages;
    // The same content reviewed further there, while unseen work stands here at the instant of the position.
    if (
      before?.version === theirs?.version &&
      String(theirs?.covered_through_completed_at) > String(before?.c) &&
      unseen(machine).some(({ id, completed_at }) => completed_at === before?.c && id < String(before.i))
    )
      counts.met += 1;
    load(machine, file, strategy, label);
    const after = rows(machine)[0];
    if (before && after && (before.c !== after.c || before.i !== after.i)) counts.moved += 1;
    if (before && after && before.r !== after.r) counts.adopted += 1;
  };

  for (let step = 0; step < steps; step += 1) {
    const at = rng.below(machines.length);
    const machine = machines[at]!;
    const action = rng.below(14);
    const label = `seed ${seed} step ${step} action ${action} machine ${at}`;
    const all = sessions(machine);
    if (action <= 1) finalize(machine);
    else if (action === 2 && all.length > 0) {
      tick();
      machine.store.updateSessionMetadata({
        sessionId: rng.pick(all).id,
        changedFiles: [rng.pick(FILES), rng.pick(FILES)],
        changedFilesMode: "replace",
      });
    } else if (action === 3) mark(machine);
    else if (action === 4) save(machine);
    else if (action === 5 && all.length > 2 && rng.next() < 0.5) {
      tick();
      const doomed = rng.pick(all).id;
      machine.store.setSessionVoid({ sessionId: doomed, voided: true, reason: "Fixture." });
      machine.store.deleteSession(doomed);
    } else if (action === 6 && all.length > 1) {
      tick();
      const [one, two] = [rng.pick(all).id, rng.pick(all).id];
      if (one !== two) {
        machine.store.linkSessions(
          {
            sessionId: one,
            relatedSessionId: two,
            relation: "related",
            linked: rng.next() < 0.6,
          },
          "agent",
        );
      }
    } else if (action === 12) {
      tick();
      request(machine);
    } else if (action === 13) {
      const instant = rows(machine)[0]?.c;
      for (let count = rng.below(3); instant && count >= 0; count -= 1) finalize(machine, instant);
      const same = machines.find((other) => other !== machine && rows(other)[0]?.version === rows(machine)[0]?.version);
      if (instant && same && rng.next() < 0.5) {
        // Someone reviews the same content further there before its file comes here.
        const theirs = rows(same)[0]?.c || instant;
        finalize(same, new Date(Math.max(Date.parse(theirs), Date.parse(instant)) + 60_000).toISOString());
        mark(same);
        bring(machine, carry(same), "newer-wins", label);
      }
    } else if (action >= 7) {
      // Mostly a fresh file, sometimes one taken earlier.
      const source = rng.pick(machines.filter((other) => other !== machine));
      const file = action === 11 && files.length > 0 ? rng.pick(files) : carry(source);
      files.push(file);
      bring(machine, file, action === 10 ? "merge" : "newer-wins", label);
    }
    check(machine, label);
  }
  counts.asked = Math.max(...machines.map(({ requests }) => requests.asked.size));
  // Every machine takes every other's file until their requests are alike: none is lost and none comes back.
  const requestRows = ({ db }: Machine) => db.prepare("SELECT * FROM knowledge_page_update_requests ORDER BY id").all();
  for (let round = 0; round < 2; round += 1)
    for (const machine of machines)
      for (const source of machines) {
        if (source === machine) continue;
        const bundle = source.store.exportProjectData({ projectIds: [projectId(source)] });
        const { known, older, requests } = source;
        const file = { bundle, known: [...known], older: [...older, ...olderThanPosition(source)], requests };
        take(machine, file, "newer-wins");
        check(machine, `seed ${seed} at the end`);
        const held = requestRows(machine);
        take(machine, file, "newer-wins");
        expect(requestRows(machine)).toEqual(held);
      }
  for (const other of machines) expect(requestRows(other)).toEqual(requestRows(machines[0]!));
  return counts;
}

describe("Knowledge page progress across machines, in random order", () => {
  it.each([2, 3])(
    "%i machines pass nothing unlisted that can matter or finished at the position's instant, keep exactly the requests no answer saw, and an import repeated writes nothing",
    { timeout: 90_000 },
    (machines) => {
      const totals = { moved: 0, asked: 0, met: 0 };
      for (let seed = 1; seed <= 12; seed += 1) {
        const { moved, asked, met } = run(seed * 977 + machines, machines, 40);
        totals.moved += moved;
        totals.asked += asked;
        totals.met += met;
      }
      expect(totals.moved).toBeGreaterThan(0);
      expect(totals.met).toBeGreaterThan(0);
      expect(totals.asked).toBeGreaterThan(12 * 3);
    },
  );
});
