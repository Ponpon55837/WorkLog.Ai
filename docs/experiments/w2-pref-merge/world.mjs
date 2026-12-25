// Two real stores on one settable clock, with fictional data only. `WI_STORAGE` names another built storage package.
/* global structuredClone, URL */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { mock } from "node:test";
import { pathToFileURL } from "node:url";

mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-03-01T02:00:00.000Z") });
const built = process.env.WI_STORAGE
  ? pathToFileURL(resolve(process.env.WI_STORAGE)).href
  : new URL("../../../packages/storage/dist/index.js", import.meta.url).href;
const { WorkIntelligenceStore } = await import(built);

export const DAY = 86_400_000;
export const passTime = (ms) => mock.timers.setTime(Date.now() + ms);

export class Pair {
  constructor({ files = false } = {}) {
    this.directory = mkdtempSync(join(tmpdir(), "wi-pref-merge-"));
    this.root = join(this.directory, "orchard");
    mkdirSync(this.root);
    this.keys = 0;
    this.stores = ["a", "b"].map(
      (name) => new WorkIntelligenceStore(files ? join(this.directory, `${name}.sqlite`) : ":memory:"),
    );
    const [a, b] = this.stores;
    this.projectId = a.addProject("Orchard", this.root).id;
    a.updateProject(this.projectId, { status: "tracked" });
    b.importProjectData({ bundle: a.exportProjectData({ type: "all" }) });
    b.updateProject(this.projectId, { status: "tracked" });
  }

  /** The other computer's root is this computer's too: both databases name one fictional folder. */
  work(store, { nextSteps = [], decisions = [], summary = "Fictional work.", ...extra } = {}) {
    passTime(1000);
    this.keys += 1;
    const result = store.finalizeSession({
      projectRoot: this.root,
      idempotencyKey: `work-${this.keys}`,
      title: `Fictional Session ${this.keys}`,
      summary,
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps },
      changedFiles: [],
      verification: { status: "passed" },
      ...extra,
    });
    if (result.outcome !== "finalized") throw new Error(JSON.stringify(result));
    return result.session;
  }

  item(store, kind) {
    const view = (name) => store.getAttention({ projectId: this.projectId, kind, view: name }).items[0];
    return view(undefined) ?? view("suppressed");
  }

  choose(store, kind, action) {
    const item = this.item(store, kind);
    passTime(1);
    return store.updateAttentionPreference({
      projectId: this.projectId,
      kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: item.preference.revision,
      action,
    });
  }

  file(store) {
    return structuredClone(store.exportProjectData({ type: "all" }));
  }

  preferences(store) {
    return store.db.prepare("SELECT * FROM attention_preferences ORDER BY id").all();
  }

  close() {
    for (const store of this.stores) store.close();
    rmSync(this.directory, { recursive: true, force: true });
  }
}
