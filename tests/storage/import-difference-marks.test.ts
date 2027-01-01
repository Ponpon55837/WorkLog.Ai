import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataRow, VersionedTable } from "../../packages/core/src/index.js";
import { identifyDifferences, markedTies } from "../../packages/storage/src/project-data-difference-marks.js";
import type { ImportDifference } from "../../packages/storage/src/project-data-differences.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directories: string[] = [];

afterEach(() => {
  vi.restoreAllMocks();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const MORNING = "2026-03-02T09:00:00.000Z";

/** A database holding one Session for each time, and their IDs. */
function withSessions(...times: string[]): { db: DatabaseSync; ids: string[] } {
  const directory = makeTemporaryDirectory("wi-marks-");
  directories.push(directory);
  const root = join(directory, "hive");
  mkdirSync(root);
  const path = join(directory, "store.sqlite");
  const store = new WorkIntelligenceStore(path, { backup: { directory: join(directory, "backups") } });
  store.updateProject(store.addProject("Hive", root).id, { status: "tracked" });
  const ids = times.map((completedAt, index) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `marked-${index}`,
      title: "Fix the login",
      summary: "Synthetic.",
      completedAt,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session");
    return saved.session.id;
  });
  store.close();
  return { db: new DatabaseSync(path), ids };
}

/** A difference as far as its identity is concerned: the copy stored here. */
const difference = (table: VersionedTable, local: ProjectDataRow): ImportDifference =>
  ({ table, id: String(local.id), local, file: local }) as ImportDifference;

describe("what tells the records of import differences apart", () => {
  it("lengthens a short ID until the records of one name and minute differ", () => {
    const { db } = withSessions();
    const evidence = (id: string) => difference("evidence", { id, reference: "pnpm test", captured_at: MORNING });

    const found = identifyDifferences(db, ["abcd1111", "abcd2222", "abzz3333"].map(evidence));

    expect(found.map(({ mark }) => mark!.shortId)).toEqual(["abcd1", "abcd2", "abzz3"]);
    db.close();
  });

  it("shows at least four characters of an id, however early two ids differ", () => {
    const { db } = withSessions();
    const evidence = (id: string) => difference("evidence", { id, reference: "pnpm test", captured_at: MORNING });

    const found = identifyDifferences(db, ["6aaa1111", "bbbb2222"].map(evidence));

    expect(found.map(({ mark }) => mark!.shortId)).toEqual(["6aaa", "bbbb"]);
    db.close();
  });

  it("gives a decision the time of its work, and marks what a choice waits for as its own row", () => {
    const { db, ids } = withSessions(MORNING);
    const decision = difference("session_decisions", { id: "decision-1", session_id: ids[0]!, text: "Round up." });
    const session = difference("sessions", { id: ids[0]!, title: "Fix the login", completed_at: MORNING });
    const differences = [decision, session];

    const identities = identifyDifferences(db, differences);
    const [tie] = markedTies(
      [
        {
          waiting: [{ projectId: "p", table: "session_decisions", id: "decision-1", newer: "file" }],
          on: [{ projectId: "p", table: "sessions", id: ids[0]!, newer: "file", name: "Fix the login" }],
        },
      ],
      differences,
      identities,
    );

    expect(identities[0]!.mark).toEqual({ time: MORNING });
    expect(tie!.on[0]!.mark).toEqual({ time: MORNING });
    db.close();
  });

  it("reads the Sessions that links name with one statement, however many links there are", () => {
    const { db, ids } = withSessions(...Array.from({ length: 12 }, () => MORNING));
    const links = ids.slice(1).map((related, index) =>
      difference("session_links", {
        id: `link-${index}`,
        session_id: ids[0]!,
        related_session_id: related,
        relation: "related",
        created_at: MORNING,
      }),
    );
    const prepare = vi.spyOn(db, "prepare");
    const statements = (count: number) => {
      prepare.mockClear();
      expect(identifyDifferences(db, links.slice(0, count))).toHaveLength(count);
      return prepare.mock.calls.length;
    };

    expect(statements(11)).toBe(statements(1));
    db.close();
  });
});
