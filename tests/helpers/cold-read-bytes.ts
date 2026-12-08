// File bytes SQLite reads to run one statement on a cold read-only connection, from Linux /proc/self/io in a child
// process: what withReadProbe cannot see (it counts the values a statement returns, not the pages it reads).
import { execFileSync } from "node:child_process";
import type { Captured } from "./query-plan.js";

export function coldReadBytes(path: string, call: Captured): { bytes: number; rows: number } {
  const script = `
    import { readFileSync } from "node:fs";
    import { DatabaseSync } from "node:sqlite";
    const [path, sql, parameters] = JSON.parse(process.argv[1]);
    const rchar = () => Number(/rchar: (\\d+)/.exec(readFileSync("/proc/self/io", "utf8"))[1]);
    const db = new DatabaseSync(path, { readOnly: true });
    db.exec("PRAGMA mmap_size = 0");
    db.prepare("SELECT 1 FROM sqlite_master LIMIT 1").get();
    const statement = db.prepare(sql);
    const before = rchar();
    const rows = statement.all(...parameters);
    const after = rchar();
    process.stdout.write(JSON.stringify({ bytes: after - before, rows: rows.length }));`;
  const output = execFileSync(
    process.execPath,
    ["--no-warnings", "--input-type=module", "-e", script, JSON.stringify([path, call.sql, call.parameters])],
    { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(output) as { bytes: number; rows: number };
}
