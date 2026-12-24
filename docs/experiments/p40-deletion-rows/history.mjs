// The truth of the scenarios: what each computer did, in order, never the rule. A row belongs to the step that made it
// (`made` compares the primary keys before and after the step), a step to the registration of the project it worked in
// and, when it wrote into an older row, to the step of that row. A deletion is what the database lost.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { expect, finalize, knowledge, PROJECT_DATA_TABLES, scratch } from "../p40-version-trigger/lib.mjs";
import { openStore } from "./product.mjs";

export function rowKeys({ store }) {
  const keys = new Set();
  for (const table of PROJECT_DATA_TABLES)
    for (const { id } of store.db.prepare(`SELECT id FROM ${table}`).all()) keys.add(`${table} ${id}`);
  return keys;
}
export const minus = (left, right) => new Set([...left].filter((key) => !right.has(key)));
export const both = (left, right) => new Set([...left].filter((key) => right.has(key)));
export function perTable(keys) {
  const counts = new Map();
  for (const key of keys) counts.set(key.split(" ")[0], (counts.get(key.split(" ")[0]) ?? 0) + 1);
  return [...counts].map(([table, count]) => `${table} ${count}`).join(", ") || "none";
}
export const bundleKeys = (bundle) =>
  new Set(PROJECT_DATA_TABLES.flatMap((table) => bundle.tables[table].map(({ id }) => `${table} ${id}`)));

let count = 0;
export class History {
  constructor(mode) {
    this.mode = mode;
    this.stepOf = new Map();
    this.open = [];
  }
  computer(name, root) {
    const folder = join(scratch, `${(count += 1)}-${name}`);
    mkdirSync(folder, { recursive: true });
    const machine = {
      name,
      folder,
      file: join(folder, "data.sqlite"),
      root: root ?? join(folder, "work"),
      gone: new Set(),
      endedSteps: new Set(),
      endedHomes: new Set(),
    };
    machine.store = openStore(machine.file, this.mode);
    this.open.push(machine);
    return machine;
  }
  /** A registration of a folder as a project; every later step of this computer there belongs to it. */
  register(machine) {
    mkdirSync(machine.root, { recursive: true });
    const home = Symbol(machine.name);
    this.made(
      machine,
      () => {
        machine.projectId = machine.store.addProject("Fictional", machine.root).id;
        machine.store.updateProject(machine.projectId, { status: "tracked" });
      },
      { home },
    );
    machine.home = home;
    return machine;
  }
  made(machine, write, { home = machine.home, partOf } = {}) {
    const before = rowKeys(machine);
    const result = write();
    const step = { home, partOf, rows: minus(rowKeys(machine), before) };
    for (const key of step.rows) this.stepOf.set(key, step);
    return { step, result };
  }
  session(machine, key, extra) {
    const { step, result } = this.made(machine, () => finalize(machine, key, extra));
    return Object.assign(step, { id: result.id });
  }
  knowledge(machine, key, extra) {
    const { step, result } = this.made(machine, () => knowledge(machine, key, extra));
    return Object.assign(step, { id: result.id });
  }
  /** Runs a deletion for good; the rows that are gone are what it deleted. */
  deleted(machine, run, { home, step } = {}) {
    const before = rowKeys(machine);
    run();
    const gone = minus(before, rowKeys(machine));
    for (const key of gone) machine.gone.add(key);
    if (home) machine.endedHomes.add(home);
    if (step) machine.endedSteps.add(step);
    return gone;
  }
  deleteProject(machine) {
    const { name } = machine.store.db.prepare("SELECT name FROM projects WHERE id = ?").get(machine.projectId);
    const gone = this.deleted(
      machine,
      () => expect(machine.store.deleteProject(machine.projectId, name), "project_deleted"),
      { home: machine.home },
    );
    // Every step that worked in the project ended with it.
    for (const key of gone)
      if (this.stepOf.get(key)?.home === machine.home) machine.endedSteps.add(this.stepOf.get(key));
    return gone;
  }
  deleteSession(machine, id, step) {
    expect(machine.store.setSessionVoid({ sessionId: id, voided: true, reason: "Fictional." }), "session_void_updated");
    return this.deleted(machine, () => expect(machine.store.deleteSession(id), "session_deleted"), { step });
  }
  /** A person takes steps back: their rows, and nothing else, may come in again. */
  tookBack(machine, steps, home) {
    for (const step of steps) {
      machine.endedSteps.delete(step);
      for (const key of step.rows) machine.gone.delete(key);
    }
    if (home) machine.endedHomes.delete(home);
  }
  /** Should this computer refuse the row? Seen and deleted here, or made in what was deleted here. */
  refuses(machine, key) {
    const step = this.stepOf.get(key);
    return (
      machine.gone.has(key) ||
      (step !== undefined &&
        (machine.endedHomes.has(step.home) || (step.partOf !== undefined && machine.endedSteps.has(step.partOf))))
    );
  }
  close() {
    for (const { store } of this.open) store.close();
  }
}
export const exported = (machine) => machine.store.exportProjectData({ type: "all" });
export const imported = (machine, bundle, options = {}) =>
  expect(machine.store.importProjectData({ bundle, strategy: "newer-wins", ...options }), "project_data_imported");
