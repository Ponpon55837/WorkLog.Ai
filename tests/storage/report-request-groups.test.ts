// A group of report requests is (project, period, dates, calendar) in the order (requested_at, id). A request waits
// unless a later one of its group answers it; one without a calendar is answered by a later one of any calendar. What a
// read of a group costs does not grow with the requests of the other calendars of its dates.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { attentionPage, everyReminder } from "../helpers/attention-pages.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

function scratch(): string {
  const directory = makeTemporaryDirectory("wi-report-groups-");
  undo.push(() => rmSync(directory, { recursive: true, force: true }));
  return directory;
}

const at = (second: number) => new Date(Date.UTC(2030, 0, 1) + second * 1000).toISOString();

interface Request {
  id: string;
  project: string | null;
  day: string;
  calendar: string | null;
  second: number;
  status: string;
  source?: string;
  /** Taken long ago and never finished: it is told as failed. */
  stalled?: true;
}

/** A store of `count` tracked projects, and a way to put requests in it as they are. */
function opened(count = 1) {
  const directory = scratch();
  const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
  undo.push(() => store.close());
  const db = store.databaseHandle;
  const projects = Array.from({ length: count }, (_, index) => {
    const root = join(directory, `project-${index}`);
    mkdirSync(root);
    const { id } = store.addProject(`Project ${index}`, root);
    store.updateProject(id, { status: "tracked" });
    return id;
  });
  const insert = db.prepare(
    `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from, range_to,
       status, requested_at, started_at, calendar_json, calendar_key, source_session_ids_json)
     VALUES (?1, ?1, ?2, ?3, 'day', ?4, ?4, ?5, ?6, ?7, ?8, ?9, ?10)`,
  );
  const put = (requests: readonly Request[]) => {
    db.exec("BEGIN");
    for (const { id, project, day, calendar, second, status, source, stalled } of requests)
      insert.run(
        id,
        project === null ? "all" : "project",
        project,
        day,
        status,
        at(second),
        status === "processing" ? (stalled ? "2001-01-01T00:00:00.000Z" : "2999-01-01T00:00:00.000Z") : null,
        calendar === null ? null : "{}",
        calendar,
        JSON.stringify(source === undefined ? [] : [source]),
      );
    db.exec("COMMIT");
  };
  return { store, db, projects, put };
}

/** Small and seeded: a failing world is the same world every time. */
function randomOf(seed: number): <T>(values: readonly T[]) => T {
  let state = seed;
  return (values) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return values[Math.floor((state / 2 ** 32) * values.length)]!;
  };
}

const isLater = (a: Request, b: Request) => a.second > b.second || (a.second === b.second && a.id > b.id);
const answers = (later: Request, earlier: Request) =>
  later.project === earlier.project &&
  later.day === earlier.day &&
  (earlier.calendar === null || later.calendar === earlier.calendar) &&
  isLater(later, earlier);

const repeat = <T>(count: number, make: (index: number) => T) => Array.from({ length: count }, (_, i) => make(i));

/** `count` requests of one calendar from `second` on. */
const run = (project: string, calendar: string | null, count: number, second: number, status: string): Request[] =>
  repeat(count, (index) => ({
    id: `r-${String(second + index).padStart(7, "0")}`,
    project,
    day: "2030-01-01",
    calendar,
    second: second + index,
    status,
  }));

const SIZES = [1, 1, 2, 3, 6];
const CALENDARS = [null, null, "", "c1", "c2", "c3"];
const CLOSED = ["failed", "failed", "completed", "cancelled"];
const GROUPS = 4_000;

describe("the report requests that wait", () => {
  it(`are the last of their group, over ${GROUPS} random groups, in the list and in the count`, () => {
    const { store, projects, put } = opened(3);
    const pick = randomOf(11);
    const openGroups = new Set<string>();
    let next = 0;
    const requests = repeat(GROUPS, (group) => {
      const project = pick([null, ...projects]);
      return repeat(pick(SIZES), (): Request => {
        const calendar = pick(CALENDARS);
        const key = JSON.stringify([group, calendar]);
        const open = calendar !== null && !openGroups.has(key) && pick([true, false, false]);
        if (open) openGroups.add(key);
        next += 1;
        return {
          // No order of the ids follows the order of the rows.
          id: `r-${String((next * 7_919) % 1_000_003).padStart(7, "0")}`,
          project,
          day: `day-${group}`,
          calendar,
          second: pick([1, 2, 3, 4]),
          status: open ? pick(["pending", "processing"]) : pick(CLOSED),
          ...(pick([false, false, false, false, true]) ? { source: "no-such-session" } : {}),
        };
      });
    }).flat();
    put(requests);
    // The newest of all statuses first, then whether it waits and its sources hold.
    const waiting = requests
      .filter((request) => !requests.some((other) => other.day === request.day && answers(other, request)))
      .filter(({ status, source }) => source === undefined && ["failed", "pending", "processing"].includes(status));
    expect(waiting.filter(({ calendar }) => calendar === null).length).toBeGreaterThan(100);

    for (const projectId of [undefined, ...projects]) {
      const query = { kind: "synthesis", ...(projectId === undefined ? {} : { projectId }) } as const;
      const expected = waiting.filter(({ project }) => projectId === undefined || project === projectId);
      const listed = everyReminder(store, query).map(({ sourceId }) => sourceId);
      expect(listed).toHaveLength(expected.length);
      expect(new Set(listed)).toEqual(new Set(expected.map(({ id }) => id)));
      expect(attentionPage(store, { ...query, limit: 1 }).total).toBe(expected.length);
    }
  });

  /** What the first page of the waiting reports costs. */
  function cost(requests: (project: string) => Request[]): number {
    const { store, db, projects, put } = opened();
    put(requests(projects[0]!));
    const read = () => attentionPage(store, { kind: "synthesis", limit: 1 });
    read();
    const { value, totals } = withReadProbe(db, read);
    expect(value.total).toBe(1);
    return totals.vmSteps!;
  }

  it.runIf(vmStepsAvailable())("cost one seek each, however many later requests another calendar has", () => {
    const both = (count: number) =>
      cost((project) => [...run(project, "c1", count, 0, "failed"), ...run(project, "c2", count, count, "completed")]);
    expect(both(800) / both(400)).toBeLessThan(2.2);
    const few = (count: number) =>
      cost((project) => [...run(project, "c1", 5, 0, "failed"), ...run(project, "c2", count, 5, "completed")]);
    expect(Math.abs(few(3_200) - few(200))).toBeLessThan(500);
  });

  it.runIf(vmStepsAvailable())(
    "cost a seek per calendar of its dates for one without a calendar, not one per request",
    () => {
      const calendars = (count: number) =>
        cost((project) => [
          ...repeat(10, (index) => run(project, `c${index}`, count, index * count, "completed")).flat(),
          ...run(project, null, 5, 10 * count, "failed"),
        ]);
      expect(Math.abs(calendars(320) - calendars(20))).toBeLessThan(500);
    },
  );
});

describe("the request a report shows", () => {
  const day = "2030-01-01";
  const stateOf = (store: WorkIntelligenceStore, projectId: string) => {
    const state = store.getReportSynthesisState({ period: "day", date: day, projectId, timeZone: "Asia/Taipei" });
    if (state.outcome !== "report_synthesis_state") throw new Error(`Expected the state, not ${state.outcome}.`);
    return state;
  };

  it("is the open one of its group that has not stalled, else the last, whoever holds the write lock", () => {
    const { store, db, projects, put } = opened();
    const other = new DatabaseSync(db.location()!);
    undo.push(() => other.close());
    const project = projects[0]!;
    const { calendarKey } = stateOf(store, project);
    const pick = randomOf(5);
    for (let world = 0; world < 400; world += 1) {
      db.exec("DELETE FROM report_synthesis_requests");
      const openAt = pick([-1, 0, 1, 2, 3]);
      const stalled = pick([false, false, true]);
      const own = repeat(4, (index): Request => ({
        id: `r-${pick([1, 2, 3, 4])}${index}`,
        project,
        day,
        calendar: calendarKey,
        second: pick([1, 2, 3]),
        status: index !== openAt ? pick(CLOSED) : stalled ? "processing" : pick(["pending", "processing"]),
        ...(stalled ? { stalled } : {}),
      }));
      put([...own, ...run(project, "another", 3, 10, "completed"), ...run(project, null, 3, 20, "failed")]);
      const last = own.reduce((latest, request) => (isLater(request, latest) ? request : latest));
      const { id } = (stalled ? undefined : own[openAt]) ?? last;
      other.exec("BEGIN IMMEDIATE");
      expect(stateOf(store, project).request?.id).toBe(id);
      other.exec("ROLLBACK");
      expect(stateOf(store, project).request?.id).toBe(id);
    }
  });

  it.runIf(vmStepsAvailable())("reads none of the requests of another calendar", () => {
    const steps = (others: number) => {
      const { store, db, projects, put } = opened();
      const project = projects[0]!;
      const { calendarKey } = stateOf(store, project);
      put([...run(project, calendarKey, 3, 0, "failed"), ...run(project, "another", others, 3, "completed")]);
      const { value, totals } = withReadProbe(db, () => stateOf(store, project));
      expect(value.request?.id).toBe("r-0000002");
      return totals.vmSteps!;
    };
    expect(Math.abs(steps(2_000) - steps(20))).toBeLessThan(100);
  });
});

describe("the index of the groups", () => {
  const INDEX = "idx_report_synthesis_requests_scope";

  function read<T>(path: string, query: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(path);
    try {
      return query(db);
    } finally {
      db.close();
    }
  }
  const open = (path: string) =>
    new WorkIntelligenceStore(path, { backup: { directory: join(path, "../backups") } }).close();
  const indexes = (path: string) =>
    read(path, (db) =>
      db
        .prepare("SELECT name, sql FROM sqlite_schema WHERE type = 'index' ORDER BY name")
        .all()
        .map(({ name, sql }) => ({ name, sql: sql === null ? null : String(sql).replaceAll(/\s+/g, " ") })),
    );
  const versionOf = (path: string) =>
    read(path, (db) => Number(db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()!.version));
  const columnsOf = (path: string) =>
    read(path, (db) =>
      db
        .prepare(`SELECT name FROM pragma_index_info('${INDEX}') ORDER BY seqno`)
        .all()
        .map(({ name }) => name),
    );
  const FORMER = ["project_id", "period", "range_from", "range_to", "requested_at"];
  const PRESENT = ["project_id", "period", "range_from", "range_to", "calendar_key", "requested_at", "id"];

  /** A file as it was before migration 86. */
  function before(directory: string): string {
    const path = join(directory, "schema-85.sqlite");
    open(path);
    read(path, (db) => undoMigrationsAfter(db, 85));
    expect(columnsOf(path)).toEqual(FORMER);
    return path;
  }

  it("is the same in a fresh file and in one upgraded from schema 46 or 85, and so is every other", () => {
    const directory = scratch();
    const fresh = join(directory, "fresh.sqlite");
    open(fresh);
    expect(columnsOf(fresh)).toEqual(PRESENT);

    const released = join(directory, "schema-46.sqlite");
    copyFileSync(join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite"), released);
    const earlier = before(directory);
    for (const path of [released, earlier]) {
      open(path);
      expect(indexes(path)).toEqual(indexes(fresh));
    }
  });

  it("is the former one after an upgrade that stops behind it, and the new one after the next", () => {
    const path = before(scratch());
    // Migration 87 makes an index of this name.
    read(path, (db) => db.exec("CREATE INDEX idx_knowledge_candidates_request ON knowledge_candidates(id)"));
    expect(() => open(path)).toThrow();
    expect(versionOf(path)).toBe(85);
    expect(columnsOf(path)).toEqual(FORMER);

    read(path, (db) => db.exec("DROP INDEX idx_knowledge_candidates_request"));
    open(path);
    expect(columnsOf(path)).toEqual(PRESENT);
  });
});
