// What a projection's rule reads must queue the projection (#659). For a projection X, a type T of its owners and every
// stored column c that `derive` for an owner of T, or `dependents`, names,
//
//   a change of c queues a type of X's `entityTypes` that reaches the owners of T
//
// or a row of X stays old after a write of c, and no reader is told. The columns are what SQLite's authorizer reports
// for the statements the rule runs, so a column in a WHERE counts as one in the select list does.
import { constants, DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { PROJECT_DATA_TABLES, type ProjectDataTable } from "../../packages/core/src/index.js";
import { CHANGE_MAP, type ChangeEntry } from "../../packages/storage/src/change-map.js";
import { PROJECTIONS } from "../../packages/storage/src/projector/projections.js";
import type { EntityRef, OwnerBatch, ProjectionDefinition } from "../../packages/storage/src/projector/projector.js";
import { registerSearchFold } from "../../packages/storage/src/search-fold.js";
import { seedProjectionInputs } from "../helpers/projection-inputs-world.js";
import { all } from "../helpers/projector-toy.js";
import { closeStore, openStore, type Opened } from "../helpers/session-paths-world.js";

let opened: Opened;
let reader: DatabaseSync;
let owners: readonly EntityRef[];
let factColumns: readonly string[];
/** Where the columns that `reader`'s statements name are added, as `table.column`, when they run. */
let reads = new Set<string>();
beforeAll(() => {
  opened = openStore();
  owners = seedProjectionInputs(opened);
  reader = columnReader(opened.db.location()!);
  factColumns = PROJECT_DATA_TABLES.flatMap((table) =>
    all<{ name: string }>(opened.db, `SELECT name FROM pragma_table_info('${table}')`).map(
      ({ name }) => `${table}.${name}`,
    ),
  );
});
afterAll(() => {
  reader.close();
  closeStore(opened);
});

/**
 * A connection of its own, so that every statement a rule keeps is made here. A statement counts when it runs: a rule
 * may prepare those of all its owners at once.
 */
function columnReader(path: string): DatabaseSync {
  const db = new DatabaseSync(path, { readOnly: true });
  registerSearchFold(db);
  const prepare = db.prepare.bind(db);
  let named = new Set<string>();
  db.setAuthorizer((action, table, column) => {
    if (action === constants.SQLITE_READ) named.add(`${table}.${column}`);
    return constants.SQLITE_OK;
  });
  db.prepare = (sql) => {
    const names = (named = new Set());
    return new Proxy(prepare(sql), {
      get(target, key) {
        const value: unknown = Reflect.get(target, key, target);
        if (typeof value !== "function") return value;
        return (...parameters: unknown[]) => {
          for (const name of names) reads.add(name);
          return (value as (...given: unknown[]) => unknown).apply(target, parameters);
        };
      },
    });
  };
  return db;
}

/** Written once with the row: no change of it can leave a derived row old. */
const NEVER_CHANGES = ["projects.id", "projects.walk_seq", "sessions.id"];

const dependentsOf = ({ dependents }: ProjectionDefinition, owner: EntityRef) => dependents?.(reader, owner) ?? [];

/** Every owner an input type leads on to. */
function expanded({ expand }: ProjectionDefinition, input: EntityRef): EntityRef[] {
  const found: EntityRef[] = [];
  let after: string | null = null;
  do {
    const batch: OwnerBatch = expand!(reader, input, after, 100);
    found.push(...batch.owners);
    after = batch.next;
  } while (after !== null);
  return found;
}

/**
 * The columns of the facts that the rule of `projection` reads for the owners of one type: in `derive`, and in the
 * `dependents` that find them, as a change of what those find has to queue the owner found.
 */
function columnsRead(projection: ProjectionDefinition, ofType: string, of = owners): string[] {
  const found = new Set<string>();
  for (const owner of of) {
    reads = new Set();
    if (owner.type === ofType) projection.derive(reader, owner);
    else if (!dependentsOf(projection, owner).some(({ type }) => type === ofType)) continue;
    for (const name of reads) found.add(name);
  }
  return factColumns.filter((name) => found.has(name) && !NEVER_CHANGES.includes(name));
}

/** The queue types whose change makes the rule run for owners of `ofType`: their own, and those the projection leads on. */
function typesReaching(projection: ProjectionDefinition, ofType: string): string[] {
  const ledOn = (type: string, id: string) =>
    type in projection.sourceKeys ? dependentsOf(projection, { type, id }) : expanded(projection, { type, id });
  return projection.entityTypes.filter(
    (type) => type === ofType || owners.some(({ id }) => ledOn(type, id).some((owner) => owner.type === ofType)),
  );
}

type Reach = "queued" | "partly" | "unqueued";

/**
 * How a change of the column reaches the owners that `types` reach: `queued` by an entry that takes every column or
 * lists this one, `partly` where the only entry takes the rows that meet a condition and lists no column, so nothing
 * says that this one was thought of, and otherwise `unqueued`.
 */
function reach(types: readonly string[], name: string): Reach {
  const [table, column] = name.split(".") as [ProjectDataTable, string];
  const entries = (CHANGE_MAP[table] as readonly ChangeEntry[]).filter(({ type }) => types.includes(type));
  if (entries.some(({ columns, when }) => (columns ? columns.includes(column) : !when))) return "queued";
  return entries.some(({ columns }) => !columns) ? "partly" : "unqueued";
}

/** The columns the rule reads for the owners of a type that are not `queued`, each with how it is reached. */
function gaps(projection: ProjectionDefinition, ofType: string, types: readonly string[], of = owners): string[] {
  return columnsRead(projection, ofType, of)
    .map((name) => `${name} ${reach(types, name)}`)
    .filter((line) => !line.endsWith(" queued"));
}

/** What a page's state reads of the Sessions it cites and of their links: `page_source` queues it for those Sessions. */
const JUDGED: Readonly<Record<string, readonly string[]>> = {
  "knowledge_page_state knowledge_page": [
    "sessions.content_seq partly",
    "session_links.session_id partly",
    "session_links.related_session_id partly",
    "session_links.removed_at partly",
  ],
};

const CASES = PROJECTIONS.flatMap((projection) =>
  Object.keys(projection.sourceKeys).map((type) => [projection.name, type, projection] as const),
);
const ENTITY_TYPES = PROJECTIONS.flatMap((projection) =>
  projection.entityTypes.map((type) => [projection.name, type, projection] as const),
);

describe("every column a projection reads queues it when it changes", () => {
  it.each(CASES)("%s, for a %s", (name, type, projection) => {
    expect(columnsRead(projection, type).length).toBeGreaterThan(1);
    expect(gaps(projection, type, typesReaching(projection, type))).toEqual(JUDGED[`${name} ${type}`] ?? []);
  });

  // One mutant for each column of the facts that no entry queues for these owners: the rule reads that one more.
  it.each(CASES)("%s, for a %s: one more column read, whichever it is, is found", (name, type, projection) => {
    const types = typesReaching(projection, type);
    const one = owners.filter((owner) => owner.type === type).slice(0, 1);
    const judged = JUDGED[`${name} ${type}`] ?? [];
    let mutants = 0;
    for (const added of factColumns) {
      const line = `${added} ${reach(types, added)}`;
      if (line.endsWith(" queued") || judged.includes(line) || NEVER_CHANGES.includes(added)) continue;
      const [table, column] = added.split(".");
      const derive: ProjectionDefinition["derive"] = (db, owner) => {
        db.prepare(`SELECT ${column} FROM ${table} LIMIT 1`).get();
        return projection.derive(db, owner);
      };
      expect(gaps({ ...projection, derive }, type, types, one)).toContain(line);
      mutants += 1;
    }
    expect(mutants).toBeGreaterThan(100);
  });

  it.each(ENTITY_TYPES)("%s: %s left out of its entityTypes is found", (_name, left, projection) => {
    const without = { ...projection, entityTypes: projection.entityTypes.filter((type) => type !== left) };
    const gapsOf = (of: ProjectionDefinition) =>
      Object.keys(of.sourceKeys).map((type) => gaps(of, type, typesReaching(of, type)));
    expect(gapsOf(without)).not.toEqual(gapsOf(projection));
  });
});
