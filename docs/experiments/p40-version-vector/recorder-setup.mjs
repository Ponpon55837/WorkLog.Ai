// Vitest setup: wraps the write half of every import a test makes and appends one JSON line per import.
import { appendFileSync } from "node:fs";
import { expect } from "vitest";
import { ProjectDataTransferService } from "../../../packages/storage/src/project-data-transfer.ts";
import { record, snapshot, unrecorded } from "./recorder.mjs";

const service = ProjectDataTransferService.prototype;
const write = service.writePlanned;
service.writePlanned = function (...input) {
  // `data_version` moves when another connection commits: some tests do that between the plan and the write lock, and
  // then the two snapshots differ by writes that are not the import's.
  const version = () => this.db.prepare("PRAGMA data_version").get().data_version;
  const [before, other] = [snapshot(this.db), version()];
  const [table, column] = (process.env.WI_WRITE_SKIP ?? "").split(".");
  const recorder = record(this.db, { skip: (...each) => each[0] === table && each[1] === column });
  let result;
  let entries;
  try {
    result = write.apply(this, input);
  } finally {
    entries = recorder.stop();
  }
  const planned = /^(insertRow|updateRow)$/;
  const rows = new Map();
  for (const entry of entries)
    if (planned.test(entry.writer)) rows.set(`${entry.tbl} ${entry.key}`, rows.get(`${entry.tbl} ${entry.key}`) ?? entry.seq);
  const groups = new Map();
  for (const { seq, tbl, key, op, col, changed, writer } of entries) {
    const first = rows.get(`${tbl} ${key}`);
    const phase = first === undefined ? "row not in the plan" : seq < first ? "before the row" : planned.test(writer) ? "the row" : "after the row";
    const name = [writer, tbl, op, col, phase].join("\t");
    const group = groups.get(name) ?? { writes: 0, changed: 0, content: 0 };
    group.writes += 1;
    if (changed > 0) group.changed += 1;
    if (changed > 1) group.content += 1;
    groups.set(name, group);
  }
  const some = (counts) => Object.values(counts ?? {}).some((count) => count > 0);
  const shapes = {
    add: some(result.additions),
    update: some(result.updates),
    skip: some(result.skipped),
    "keep local": some(result.keptLocal),
    conflict: some(result.conflicts),
    "merged or replaced": some(result.renumbered) || some(result.replacedLocal),
    "mapped to another path or project": (result.remappedPaths?.length ?? 0) > 0 || (result.autoRemaps?.length ?? 0) > 0,
    "holds deleted data": (result.conflictGroups ?? []).some((group) => group.category === "deleted"),
  };
  const alone = version() === other;
  const missing = alone ? unrecorded(before, snapshot(this.db), entries) : [];
  appendFileSync(process.env.WI_WRITE_LOG, `${JSON.stringify({ test: expect.getState().currentTestName, shapes, alone, groups: [...groups], missing })}\n`);
  return result;
};
