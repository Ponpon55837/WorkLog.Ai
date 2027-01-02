import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { buildProjections } from "../helpers/build-projections.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { LAST_RELEASED_SCHEMA_VERSION } from "../helpers/schema-versions.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * What is deleted is in no byte of the main file, the WAL or a staging copy: every permanent deletion, on a projection
 * in every state, in a new database and in one the last release wrote and left stale content in.
 */

const NEIGHBOURS = 40;

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Letters only, so a full-text index holds it as one term, which it stores without the prefix shared with another. */
const word = () => Array.from(randomBytes(36), (byte) => String.fromCharCode(97 + (byte % 26))).join("");

function open(directory: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(join(directory, "work-intelligence.sqlite"), {
    backup: { directory: join(directory, "backups") },
  });
  stores.push(store);
  return store;
}

function filled() {
  const directory = makeTemporaryDirectory("wi-residue-");
  directories.push(directory);
  const store = open(directory);
  const words = { title: word(), summary: word(), path: word(), page: word() };
  const project = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, name, root };
  };
  const save = (root: string, key: string, title: string, summary: string, path: string) => {
    const made = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title,
      summary,
      changedFiles: [`src/${path}.ts`],
    });
    if (made.outcome !== "finalized") throw new Error(made.outcome);
    return made.session.id;
  };
  const [kept, doomed] = [project("kept"), project("doomed")];
  let sessionId = "";
  for (let index = 0; index < NEIGHBOURS; index += 1) {
    save(kept.root, `n${index}`, `Title ${word()}`, `Summary ${word()} `.repeat(1 + (index % 9)), word());
    if (index === NEIGHBOURS / 2) sessionId = save(doomed.root, "marked", words.title, words.summary, words.path);
  }
  const page = store.requestKnowledgePageUpdate({
    projectRoot: doomed.root,
    slug: "frames",
    title: `Page ${words.page}`,
    question: `Which ${words.page}?`,
  });
  if (page.outcome !== "knowledge_page_update_requested") throw new Error(page.outcome);
  return { directory, store, words, doomed, sessionId, pageId: page.page.id };
}
type Filled = ReturnType<typeof filled>;

/** The file as a build that zeroed nothing left it: its schema, and copies of the content in space it had freed. */
function wroteByLastRelease(made: Filled): WorkIntelligenceStore {
  stores.splice(stores.indexOf(made.store), 1);
  made.store.close();
  const earlier = new DatabaseSync(join(made.directory, "work-intelligence.sqlite"));
  try {
    undoMigrationsAfter(earlier, LAST_RELEASED_SCHEMA_VERSION);
    earlier.exec("PRAGMA secure_delete = OFF; CREATE TABLE scratch (text TEXT)");
    const insert = earlier.prepare("INSERT INTO scratch (text) VALUES (?)");
    for (let index = 0; index < 100; index += 1) insert.run(Object.values(made.words).join(" ").repeat(5));
    earlier.exec("DROP TABLE scratch; PRAGMA wal_checkpoint(TRUNCATE)");
  } finally {
    earlier.close();
  }
  return open(made.directory);
}

const slice = (store: WorkIntelligenceStore, work: "changes" | "walk", maxEntities: number) =>
  PROJECTIONS.forEach((projection) => runProjectionSlice(store.databaseHandle, projection, work, { maxEntities }));

/** How many of `words` are in the file, its WAL or a staging copy, by their ends. */
function left(directory: string, words: readonly string[]): number {
  const database = join(directory, "work-intelligence.sqlite");
  const backups = join(directory, "backups");
  const staging = existsSync(backups) ? readdirSync(backups).filter((name) => name.startsWith(".")) : [];
  expect(staging).toEqual([]);
  const bytes = Buffer.concat(
    [database, `${database}-wal`].filter((path) => existsSync(path)).map((path) => readFileSync(path)),
  );
  return words.filter((text) => bytes.includes(text.slice(-20))).length;
}

const STATES: ReadonlyArray<readonly [string, (store: WorkIntelligenceStore) => void]> = [
  ["complete", (store) => buildProjections(store)],
  [
    "behind",
    (store) => {
      buildProjections(store);
      store.databaseHandle.exec("UPDATE sessions SET title = title || ' later'");
      slice(store, "changes", 5);
    },
  ],
  [
    "being rebuilt",
    (store) => {
      buildProjections(store);
      store.databaseHandle.exec("UPDATE projection_state SET version = version - 1");
      slice(store, "walk", 25);
    },
  ],
];

const KINDS: ReadonlyArray<
  readonly [string, ReadonlyArray<keyof Filled["words"]>, (store: WorkIntelligenceStore, made: Filled) => unknown]
> = [
  [
    "a Session",
    ["title", "summary", "path"],
    (store, { sessionId }) => {
      store.setSessionVoid({ sessionId, voided: true, reason: "Synthetic." });
      return store.deleteSession(sessionId);
    },
  ],
  [
    "a project",
    ["title", "summary", "path", "page"],
    (store, { doomed }) => store.deleteProject(doomed.id, doomed.name),
  ],
  ["a Knowledge page", ["page"], (store, { pageId }) => store.deleteKnowledgePage(pageId)],
];

const CASES = KINDS.flatMap(([kind, held, remove]) =>
  STATES.flatMap(([state, reach]) => [false, true].map((upgraded) => ({ kind, held, remove, state, reach, upgraded }))),
);

describe("the bytes of a deleted record", () => {
  it.each(CASES)(
    "are gone: $kind, the projections $state, upgraded from the last release: $upgraded",
    ({ held, remove, reach, upgraded }) => {
      const made = filled();
      const store = upgraded ? wroteByLastRelease(made) : made.store;
      reach(store);
      const words = held.map((name) => made.words[name]);
      expect(left(made.directory, words)).toBe(words.length);
      expect(remove(store, made)).toMatchObject({ fileRewritten: true });
      expect(left(made.directory, words)).toBe(0);
    },
  );
});
