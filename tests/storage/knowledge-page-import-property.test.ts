import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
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
}

interface Carried {
  bundle: ProjectDataExport;
  known: string[];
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
  const root = mkdtempSync(join(tmpdir(), "wi-import-property-"));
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
    return { store, db, known: new Set(from?.known) };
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
  const finalize = (machine: Machine) => {
    tick();
    machine.store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${(counter += 1)}`,
      title: `Session ${counter}`,
      summary: "Synthetic.",
      ...(rng.next() < 0.85 ? { changedFiles: someFiles() } : {}),
      completedAt: new Date(Date.UTC(2030, 0, 1, rng.below(12), rng.below(3))).toISOString(),
      verification: { status: "passed" },
    });
    tick();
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
    machine.store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      reviewToken: context.reviewToken,
      ...(through ? { throughSessionId: through } : {}),
    });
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
        matters: candidate(session.id, sessionFiles(session)),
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
        !now(session.id, sessionFiles(session)),
    );
    return [...before.map(({ id }) => id), ...passedBy(machine).flatMap(({ id, matters }) => (matters ? [] : [id]))];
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
    });
  };
  const carry = (machine: Machine): Carried => {
    tick();
    const bundle = machine.store.exportProjectData({ type: "project", projectId: projectId(machine) });
    const known = [...machine.known];
    if (rng.next() < 0.8) return { bundle: JSON.parse(JSON.stringify(bundle)) as ProjectDataExport, known };
    // The documented limit: no one can tell from an earlier schema's file what its machine still had pending.
    const old = { ...JSON.parse(JSON.stringify(bundle)), schemaVersion: 71 } as ProjectDataExport;
    return { bundle: old, known: [...known, ...sessions(machine).map(({ id }) => id)] };
  };
  const revision = (machine: Machine) =>
    (machine.db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r;
  const load = (machine: Machine, file: Carried, strategy: "merge" | "newer-wins", label: string) => {
    tick();
    machine.store.importProjectData({ bundle: file.bundle, strategy });
    for (const id of file.known) machine.known.add(id);
    const before = [rows(machine), revision(machine)];
    tick();
    machine.store.importProjectData({ bundle: file.bundle, strategy });
    expect([rows(machine), revision(machine)], `${label}: the second import writes`).toEqual(before);
  };
  const first = open();
  for (let index = 0; index < 3; index += 1) finalize(first);
  first.store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  save(first);
  mark(first);
  const machines = [first, ...Array.from({ length: machineCount - 1 }, () => open(carry(first)))];
  const files: Carried[] = [];
  const counts = { adopted: 0, moved: 0 };

  for (let step = 0; step < steps; step += 1) {
    const at = rng.below(machines.length);
    const machine = machines[at]!;
    const action = rng.below(12);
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
        machine.store.linkSessions({
          sessionId: one,
          relatedSessionId: two,
          relation: "related",
          linked: rng.next() < 0.6,
        });
      }
    } else if (action >= 7) {
      // Mostly a fresh file, sometimes one taken earlier.
      const source = rng.pick(machines.filter((other) => other !== machine));
      const file = action === 11 && files.length > 0 ? rng.pick(files) : carry(source);
      files.push(file);
      const before = rows(machine)[0];
      load(machine, file, action === 10 ? "merge" : "newer-wins", label);
      const after = rows(machine)[0];
      if (before && after && (before.c !== after.c || before.i !== after.i)) counts.moved += 1;
      if (before && after && before.r !== after.r) counts.adopted += 1;
    }
    check(machine, label);
  }
  return counts;
}

describe("Knowledge page progress across machines, in random order", () => {
  it.each([2, 3])(
    "%i machines pass nothing unlisted that can matter, and an import repeated writes nothing",
    { timeout: 90_000 },
    (machines) => {
      let moved = 0;
      for (let seed = 1; seed <= 12; seed += 1) moved += run(seed * 977 + machines, machines, 40).moved;
      expect(moved).toBeGreaterThan(0);
    },
  );
});
