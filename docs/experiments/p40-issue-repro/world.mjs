// Synthetic machines on the built product: each one is its own temporary database; all use one project folder.
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/store.js";

const RealDate = globalThis.Date;
let clock = RealDate.UTC(2030, 0, 1);

/** The product reads the wall clock through `new Date()` and `Date.now()`; a world sets what they say. */
class SetDate extends RealDate {
  constructor(...args) {
    if (args.length === 0) super(clock);
    else super(...args);
  }
  static now() {
    return clock;
  }
}

let template;

/** A closed, empty database made once per process: copying it saves running every migration for each world. */
function emptyDatabase() {
  if (template) return template;
  const directory = mkdtempSync(join(tmpdir(), "wi-p40-empty-"));
  process.on("exit", () => rmSync(directory, { recursive: true, force: true }));
  const file = join(directory, "data.sqlite");
  new WorkIntelligenceStore(file).close();
  template = file;
  return template;
}

export function ok(result, outcome) {
  if (result.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 300)}`);
  return result;
}

export class World {
  constructor() {
    emptyDatabase();
    this.directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-p40-")));
    this.root = join(this.directory, "project");
    mkdirSync(this.root);
    this.stores = [];
    this.keys = 0;
    clock = RealDate.UTC(2030, 0, 1);
    globalThis.Date = SetDate;
  }

  tick(milliseconds = 60_000) {
    clock += milliseconds;
  }

  key(prefix) {
    this.keys += 1;
    return `${prefix}-${this.keys}`;
  }

  /** Only the first machine of a world starts from the copy, so two machines never share a database id. */
  machine(name) {
    const file = join(this.directory, name, "data.sqlite");
    if (this.stores.length === 0) {
      mkdirSync(join(this.directory, name));
      copyFileSync(emptyDatabase(), file);
    }
    const store = new WorkIntelligenceStore(file);
    this.stores.push(store);
    return store;
  }

  /** A first machine with the tracked project on it. */
  tracked(name = "a") {
    const store = this.machine(name);
    const project = store.addProject("Fictional orchard", this.root);
    store.updateProject(project.id, { status: "tracked" });
    return { store, projectId: project.id };
  }

  finalize(store, extra = {}) {
    this.tick();
    const key = extra.idempotencyKey ?? this.key("session");
    return ok(
      store.finalizeSession({
        projectRoot: this.root,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: `Fictional summary for ${key}.`,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
        ...extra,
      }),
      "finalized",
    ).session.id;
  }

  close() {
    globalThis.Date = RealDate;
    for (const store of this.stores) store.close();
    rmSync(this.directory, { recursive: true, force: true });
  }
}

export function inWorld(run) {
  const world = new World();
  try {
    return run(world);
  } finally {
    world.close();
  }
}

export const exportOf = (store, projectId) => store.exportProjectData({ type: "project", projectId });
