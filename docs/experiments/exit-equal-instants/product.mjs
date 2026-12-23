// The built product behind the runners (`pnpm build` first; WI_PRODUCT_ROOT names another checkout): one store in
// memory, a clock the script sets, and ids whose order the script chooses.
import crypto from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { mock } from "node:test";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(process.env.WI_PRODUCT_ROOT ?? join(HERE, "../../.."));

// The first group of every id made during a call is the rank the script gave, so ids compare as ranks do.
let rank = 0;
let made = 0;
const hex = (value, digits) => value.toString(16).padStart(digits, "0");
crypto.randomUUID = () => `${hex(rank, 8)}-0000-4000-8000-${hex((made += 1), 12)}`;
syncBuiltinESMExports();
const { WorkIntelligenceStore } = await import(pathToFileURL(join(ROOT, "packages/storage/dist/index.js")).href);

const scratch = mkdtempSync(join(tmpdir(), "wi-equal-instants-"));
const MINUTE = 60_000;
const START = Date.UTC(2030, 0, 1, 10);
mock.timers.enable({ apis: ["Date"], now: START });

let store = new WorkIntelligenceStore(":memory:");
let worlds = 0;
process.on("exit", () => {
  store.close();
  rmSync(scratch, { recursive: true, force: true });
});

/** The answer, when its outcome is the one the script needs. */
export function expect(result, outcome) {
  if (result?.outcome !== outcome) throw new Error(`Expected ${outcome}, got ${JSON.stringify(result).slice(0, 500)}`);
  return result;
}

/** One tracked project. Instants 0, 1, ... are whole minutes from 10:00; the clock starts at 09:00. */
export class ProductWorld {
  #names = 0;

  constructor() {
    // A project per world: a store costs its whole schema. Renewed at times, so its size does not slow the reads.
    if ((worlds += 1) % 200 === 0) {
      store.close();
      store = new WorkIntelligenceStore(":memory:");
    }
    this.store = store;
    this.setClock(-60);
    this.root = join(scratch, `${worlds}`);
    mkdirSync(this.root);
    this.projectId = store.addProject(`Fictional ${worlds}`, this.root).id;
    store.updateProject(this.projectId, { status: "tracked" });
  }

  setClock(minutes) {
    mock.timers.setTime(START + minutes * MINUTE);
  }

  instant(minutes) {
    return new Date(START + minutes * MINUTE).toISOString();
  }

  minutes(instant) {
    return (Date.parse(instant) - START) / MINUTE;
  }

  key() {
    return `key-${worlds}-${(this.#names += 1)}`;
  }

  /** `at` undefined: completed when the clock says, as work saved at once is. */
  finalize({ at, id }, { nextSteps = [], ...input } = {}, context = {}) {
    rank = id + 1;
    const result = this.store.finalizeSession(
      {
        projectRoot: this.root,
        idempotencyKey: this.key(),
        title: `Fictional work ${id}`,
        summary: `Fictional summary ${id}.`,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
        changedFiles: [],
        verification: { status: "passed" },
        ...(at === undefined ? {} : { completedAt: this.instant(at) }),
        ...input,
      },
      context,
    );
    rank = 0;
    expect(result, "finalized");
    if (!result.session.id.startsWith(hex(id + 1, 8))) throw new Error("The Session did not take its rank.");
    return result;
  }

  knowledge(appliesTo) {
    const result = this.store.recordKnowledge({
      projectRoot: this.root,
      idempotencyKey: this.key(),
      kind: "gotcha",
      title: "Fictional rule",
      body: "Fictional body.",
      ...(appliesTo ? { appliesTo } : {}),
    });
    return expect(result, "knowledge_recorded").knowledge.id;
  }
}
