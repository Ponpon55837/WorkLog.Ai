// An older database holds no text that the cells of today take for one nobody can read.
import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { decode, type Cell } from "../../packages/core/src/index.js";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { CELLS } from "../../packages/storage/src/stored-cells.js";
import { copySample } from "../helpers/sample-copy.js";

const SAMPLES = fileURLToPath(new URL("../fixtures/upgrade", import.meta.url));
const COLUMNS = Object.entries(CELLS).flatMap(([table, cells]) =>
  Object.entries(cells as Readonly<Record<string, Cell<unknown>>>).map(([name, cell]) => ({ table, name, cell })),
);

it.each(readdirSync(SAMPLES).filter((name) => name.endsWith(".sqlite")))("%s, once upgraded", (sample) => {
  const { databasePath } = copySample(`${SAMPLES}/${sample}`);
  const db = new DatabaseSync(databasePath);
  try {
    initializeWorkIntelligenceDatabase(db, databasePath);
    const read = COLUMNS.flatMap(({ table, name, cell }) => {
      // The other kinds of diagram hold their own language, which is no JSON.
      const where = table === "session_diagrams" && name === "source" ? " WHERE kind = 'architecture'" : "";
      const rows = db.prepare(`SELECT ${name} AS text FROM ${table}${where}`).all() as Array<{ text: string | null }>;
      return rows.map(({ text }) => ({ column: `${table}.${name}`, text, kind: decode(cell, text).kind }));
    });
    expect(read.filter(({ kind }) => kind === "value").length).toBeGreaterThan(20);
    expect(read.filter(({ kind }) => kind === "unreadable")).toEqual([]);
  } finally {
    db.close();
  }
});
