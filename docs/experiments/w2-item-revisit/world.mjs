// A real store of the built product on a settable clock, with fictional data only. Build first: `pnpm build`.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { mock } from "node:test";

mock.timers.enable({ apis: ["Date"], now: Date.parse("2030-03-01T02:00:00.000Z") });
const { WorkIntelligenceStore } = await import("../../../packages/storage/dist/index.js");

export const MINUTE = 60_000;
export const DAY = 24 * 60 * MINUTE;
export const setClock = (instant) => mock.timers.setTime(typeof instant === "string" ? Date.parse(instant) : instant);
export const passTime = (ms) => setClock(Date.now() + ms);

export function randomOf(seed) {
  let state = seed >>> 0;
  const next = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const below = (n) => Math.floor(next() * n);
  return { next, below, pick: (list) => list[below(list.length)] };
}

let worlds = 0;

export class World {
  constructor() {
    this.root = mkdtempSync(join(tmpdir(), "wi-item-revisit-"));
    this.store = new WorkIntelligenceStore(join(this.root, "fictional.sqlite"));
    this.db = this.store.db;
    this.projects = [];
    this.keys = 0;
    this.name = `world-${(worlds += 1)}`;
  }

  addProject(name) {
    const root = join(this.root, name.toLowerCase());
    mkdirSync(root);
    const project = this.store.addProject(name, root);
    this.store.updateProject(project.id, { status: "tracked" });
    this.projects.push({ id: project.id, root });
    return this.projects.at(-1);
  }

  finalize(project, nextSteps, extra = {}) {
    passTime(MINUTE);
    this.keys += 1;
    const result = this.store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `${this.name}-${this.keys}`,
      title: `Fictional Session ${this.keys}`,
      summary: "Fictional work.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
      changedFiles: [],
      verification: { status: "passed" },
      ...extra,
    });
    if (result.outcome !== "finalized") throw new Error(`finalize: ${JSON.stringify(result)}`);
    return result.session;
  }

  rewriteSteps(session, nextSteps) {
    this.keys += 1;
    const result = this.store.updateSessionWorkSummary({
      sessionId: session,
      idempotencyKey: `${this.name}-rewrite-${this.keys}`,
      mode: "replace",
      reason: "Fictional correction.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps },
    });
    if (!/updated/.test(result.outcome)) throw new Error(`rewrite: ${JSON.stringify(result)}`);
    return result;
  }

  /** Every item of a status as the released product lists it, all pages. */
  listed(status, projectId) {
    const items = [];
    for (let page = 1; ; page += 1) {
      const result = this.store.listOutstandingItems({ status, projectId, page, pageSize: 100 });
      if (result.outcome !== "outstanding_items") throw new Error(JSON.stringify(result));
      items.push(...result.items);
      if (!result.pageInfo.hasNext) return items;
    }
  }

  close() {
    this.store.close();
    rmSync(this.root, { recursive: true, force: true });
  }
}
