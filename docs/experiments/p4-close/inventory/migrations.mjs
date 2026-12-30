/*
 * Per schema version (#736): the triggers it has, and what its migration writes to `sessions` or deletes with a cascade.
 * Every migration is run on an empty database under SQLite's authorizer, which names each table a statement writes and the
 * trigger it writes it from. A step in Node that finds no row there writes nothing, so the texts of the statements each
 * migration can reach in the source are read as well; both are given.
 */
import { DatabaseSync, constants } from "node:sqlite";
import ts from "typescript";
import { DATABASE_SCHEMA } from "../../../../packages/storage/dist/database-schema.js";
import {
  applySchemaMigrations,
  SCHEMA_MIGRATION_VERSIONS,
} from "../../../../packages/storage/dist/schema-migrations.js";
import { declarationIn, readSources } from "./source.mjs";

const { SQLITE_OK, SQLITE_INSERT, SQLITE_UPDATE, SQLITE_DELETE, SQLITE_DROP_TABLE } = constants;
const WRITES = new Map([
  [SQLITE_INSERT, "insert"],
  [SQLITE_UPDATE, "update"],
  [SQLITE_DELETE, "delete"],
  [SQLITE_DROP_TABLE, "drop"],
]);

const triggersOf = (db) =>
  new Map(
    db
      .prepare("SELECT name, tbl_name, sql FROM sqlite_master WHERE type = 'trigger' ORDER BY name")
      .all()
      .map(({ name, tbl_name, sql }) => [name, { table: tbl_name, sql }]),
  );
const tablesOf = (db) =>
  db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
    .all()
    .map(({ name }) => name);

/** Parent table → the tables whose rows go with its rows. */
function cascades(db) {
  const children = new Map();
  for (const table of tablesOf(db))
    for (const { table: parent, on_delete: action } of db.prepare(`PRAGMA foreign_key_list("${table}")`).all())
      if (action === "CASCADE") children.set(parent, (children.get(parent) ?? new Set()).add(table));
  return children;
}

/** Every text in the source a migration can reach: its own, and those of the functions and constants it names. */
function textsOf({ checker, sources }) {
  const file = [...sources.values()].find(({ fileName }) => fileName.endsWith("/schema-migrations.ts"));
  let list;
  const find = (node) => {
    if (ts.isVariableDeclaration(node) && node.name.getText() === "MIGRATIONS") list = node.initializer;
    else ts.forEachChild(node, find);
  };
  find(file);
  while (list && !ts.isArrayLiteralExpression(list)) list = list.expression;
  const own = new Set(sources.values());
  return new Map(
    list.elements.map((element, index) => {
      const texts = [];
      const seen = new Set();
      const read = (node) => {
        if (ts.isStringLiteralLike(node) || ts.isTemplateExpression(node)) texts.push(node.getText());
        if (ts.isIdentifier(node)) {
          const declaration = declarationIn(checker, node);
          const useful =
            declaration &&
            own.has(declaration.getSourceFile()) &&
            (ts.isFunctionDeclaration(declaration) ||
              (ts.isVariableDeclaration(declaration) && ts.isVariableStatement(declaration.parent.parent)));
          if (useful && !seen.has(declaration)) {
            seen.add(declaration);
            read(declaration);
          }
        }
        ts.forEachChild(node, read);
      };
      read(element);
      return [SCHEMA_MIGRATION_VERSIONS[index], texts.join("\n")];
    }),
  );
}
const named = (text, pattern) => new Set([...text.matchAll(pattern)].map(([, table]) => table));

export function migrationInventory() {
  const texts = textsOf(readSources());
  const db = new DatabaseSync(":memory:");
  db.exec(DATABASE_SCHEMA);
  db.exec("CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
  const mark = db.prepare(
    "INSERT OR IGNORE INTO schema_migrations (version, name, applied_at) VALUES (?, 'later', '')",
  );
  const unmark = () => db.exec("DELETE FROM schema_migrations WHERE name = 'later'");
  const rows = [];
  for (const [index, version] of SCHEMA_MIGRATION_VERSIONS.entries()) {
    const before = triggersOf(db);
    const children = cascades(db);
    const writes = new Map();
    for (const later of SCHEMA_MIGRATION_VERSIONS.slice(index + 1)) mark.run(later);
    db.setAuthorizer((action, table, _column, _schema, trigger) => {
      const verb = WRITES.get(action);
      if (verb && !table.startsWith("sqlite_") && table !== "schema_migrations")
        writes.set(`${verb} ${table} ${trigger ?? ""}`, { verb, table, trigger: trigger ?? undefined });
      return SQLITE_OK;
    });
    applySchemaMigrations(db, { timeHashes: null });
    db.setAuthorizer(null);
    unmark();
    const after = triggersOf(db);
    const text = texts.get(version);
    const deleted = new Set([
      ...[...writes.values()].filter(({ verb }) => verb === "delete" || verb === "drop").map(({ table }) => table),
      ...named(text, /\bDELETE FROM (\w+)/g),
      ...named(text, /\bDROP TABLE (?:IF EXISTS )?(\w+)/g),
    ]);
    const updated = [...writes.values()].filter(({ table, trigger }) => table === "sessions" && !trigger);
    rows.push({
      version,
      triggers: after.size,
      added: [...after.keys()].filter((name) => !before.has(name)),
      changed: [...after.keys()].filter((name) => before.has(name) && before.get(name).sql !== after.get(name).sql),
      removed: [...before.keys()].filter((name) => !after.has(name)),
      onSessions: [...after].filter(([, { table }]) => table === "sessions").map(([name]) => name),
      writesSessions: [...new Set(updated.map(({ verb }) => verb))],
      canWriteSessions: /\b(?:UPDATE(?: OR \w+)? sessions\b|INTO sessions\b|DELETE FROM sessions\b)/.test(text),
      // The table is known only when it runs, such as every table with a time.
      writesNamedLater: /\bUPDATE(?: OR \w+)? (?:"?\$\{)|\bDELETE FROM "?\$\{/.test(text),
      // What those writes set off: the triggers, and the tables they write.
      setsOff: updated.length
        ? [
            ...new Set(
              [...writes.values()]
                .filter(({ trigger }) => trigger)
                .map(({ trigger, table }) => `${trigger} → ${table}`),
            ),
          ]
        : [],
      cascades: [...deleted]
        .filter((table) => children.has(table))
        .map((table) => ({ table, children: [...children.get(table)].sort() })),
    });
  }
  db.close();
  return rows;
}
