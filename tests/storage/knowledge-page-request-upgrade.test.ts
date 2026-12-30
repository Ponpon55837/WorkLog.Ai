// The one time a page held before migration 94 becomes one request, the same one whichever way it arrives (#609).
import type { DatabaseSync } from "node:sqlite";
import { beforeEach, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { IMPORT_PATHS } from "../helpers/import-paths.js";
import { CELL_SCHEMA, exchange, holdClock, PageComputer, tick } from "../helpers/page-request-world.js";

let a: PageComputer;

beforeEach(() => {
  holdClock();
  a = PageComputer.withProject();
});

/** `file` as the release before migration 94 wrote it. */
function olderExport(file: ProjectDataExport): ProjectDataExport {
  const { knowledge_page_update_requests: requests = [], ...tables } = file.tables;
  for (const page of tables.knowledge_pages) {
    const waiting = requests.flatMap((row) =>
      row.page_id === page.id && row.answered_by === null ? [String(row.requested_at)] : [],
    );
    page.update_requested_at = waiting.sort().at(-1) ?? null;
  }
  // No row had a version of its own then.
  for (const rows of Object.values(tables)) for (const row of rows) delete row.vv;
  return { ...file, schemaVersion: CELL_SCHEMA, tables: tables as ProjectDataExport["tables"] };
}

const revisionOf = (db: DatabaseSync) =>
  (db.prepare("SELECT data_revision AS n FROM change_revisions").get() as { n: number }).n;

const waitingTimes = (computer: PageComputer) => computer.rows().map((row) => [row.requested_at, row.answered_by]);

/** Every state the cell of a page can be in, and what waits then. */
const STATES: ReadonlyArray<[string, (computer: PageComputer) => void, number]> = [
  ["never written, asked", (c) => void c.request(), 1],
  ["written, nothing asked since", (c) => void c.writePage(), 0],
  ["written, asked since", (c) => void c.writePage().request(), 1],
  // The cell held the later time alone, so the earlier request was gone before the upgrade.
  ["asked twice", (c) => void [c.writePage().request(), tick(), c.request()], 1],
];

describe("a page of an earlier version", () => {
  it.each(STATES)("%s: an upgrade, a whole file and a streamed one give the same rows", (_, make, count) => {
    make(a);
    let revision = 0;
    const older = a.olderFile(CELL_SCHEMA, (db) => void (revision = revisionOf(db)));
    const file = olderExport(a.file());
    const cell = file.tables.knowledge_pages[0]!.update_requested_at;
    const pageId = a.page().id;
    tick();
    const upgraded = a.upgraded(older);
    expect(upgraded.rows()).toEqual(
      cell
        ? [
            {
              id: `page:${pageId}:${String(cell)}`,
              page_id: pageId,
              project_id: a.projectId,
              requested_at: cell,
              answered_by: null,
            },
          ]
        : [],
    );
    expect(upgraded.rows()).toHaveLength(count);
    expect(revisionOf(upgraded.store.databaseHandle)).toBe(revision);
    expect(upgraded.page().updateRequestedAt).toBe(cell ?? undefined);
    for (const path of IMPORT_PATHS) {
      const empty = PageComputer.withProject();
      empty.take(file, "merge", path);
      expect(waitingTimes(empty), path).toEqual(waitingTimes(upgraded));
      expect(empty.rows().map(({ id }) => id)).toEqual(upgraded.rows().map(({ id }) => id));
    }
  });

  it("gives one request one id on two computers that upgrade apart, and one answer ends it on both", () => {
    a.writePage().request();
    const older = a.olderFile();
    const first = a.upgraded(older);
    tick(86_400_000);
    const second = a.upgraded(older);
    expect(second.rows()).toEqual(first.rows());
    first.save(first.read().reviewToken);
    expect(exchange(first, second)).toBeLessThanOrEqual(2);
    expect([first.pending(), second.pending()]).toEqual([[], []]);
    expect(second.rows()).toEqual(first.rows());
  });

  it.each(IMPORT_PATHS)("an older file does not bring back a request answered here (%s)", (path) => {
    a.writePage().request();
    const older = a.olderFile();
    const file = olderExport(a.file());
    const upgraded = a.upgraded(older);
    upgraded.check(upgraded.read().reviewToken);
    const answered = upgraded.rows();
    for (const strategy of ["merge", "newer-wins"] as const) {
      expect(upgraded.take(file, strategy, path).changed).toBe(false);
    }
    expect(upgraded.rows()).toEqual(answered);
    expect(upgraded.pending()).toEqual([]);
  });

  // The cell was emptied by the answer, so nothing tells the file's request from a new one; no clock is asked.
  it.each(IMPORT_PATHS)("an older file asks once more for a request answered before the upgrade (%s)", (path) => {
    a.writePage().request();
    const file = olderExport(a.file());
    tick();
    a.webSave(a.page());
    const upgraded = a.upgraded(a.olderFile());
    expect(upgraded.rows()).toEqual([]);
    expect(upgraded.take(file, "newer-wins", path).changed).toBe(true);
    expect(upgraded.pending()).toHaveLength(1);
    expect(upgraded.take(file, "newer-wins", path).changed).toBe(false);
    upgraded.webAnswer(upgraded.page(), "checked");
    const answered = upgraded.rows();
    for (let time = 0; time < 2; time += 1) expect(upgraded.take(file, "newer-wins", path).changed).toBe(false);
    expect(upgraded.rows()).toEqual(answered);
    expect(upgraded.pending()).toEqual([]);
  });

  it.each(IMPORT_PATHS)(
    "reads a time spelled another way as the same request, and refuses one that is none (%s)",
    (path) => {
      a.writePage().request();
      const upgraded = a.upgraded(a.olderFile());
      const file = olderExport(a.file());
      const [page] = file.tables.knowledge_pages;
      page!.update_requested_at = String(page!.update_requested_at).replace("Z", "+00:00");
      const empty = PageComputer.withProject();
      empty.take(file, "newer-wins", path);
      expect(empty.rows().map(({ id }) => id)).toEqual(upgraded.rows().map(({ id }) => id));
      expect(upgraded.take(file, "newer-wins", path).additions.knowledge_page_update_requests).toBe(0);
      page!.update_requested_at = "yesterday";
      const before = empty.rows();
      expect(() => empty.take(file, "newer-wins", path)).toThrow(/update_requested_at/);
      expect(empty.rows()).toEqual(before);
    },
  );

  it("upgrades from before the times had one spelling, with that request's reminder hidden", () => {
    a.writePage().request();
    const requestedAt = a.page().updateRequestedAt!;
    const { id: pageId } = a.page();
    const spelled = requestedAt.replace("Z", "+00:00");
    const older = a.olderFile(56, (db: DatabaseSync) => {
      db.prepare("UPDATE knowledge_pages SET update_requested_at = ?").run(spelled);
      db.prepare(
        `INSERT INTO attention_preferences (id, project_id, kind, source_id, source_revision, state, revision, updated_at)
         VALUES ('hidden', ?, 'knowledge_page', ?, ?, 'hidden', 1, ?)`,
      ).run(a.projectId, pageId, "0".repeat(64), requestedAt);
    });
    const upgraded = a.upgraded(older);
    expect(upgraded.rows()).toMatchObject([
      { id: `page:${pageId}:${requestedAt}`, requested_at: requestedAt, answered_by: null },
    ]);
    const preference = upgraded.store.databaseHandle
      .prepare("SELECT source_id, state FROM attention_preferences")
      .get();
    expect(preference).toMatchObject({ source_id: pageId, state: "hidden" });
  });
});
