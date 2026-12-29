import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import { describe, it } from "vitest";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { PageHistory } from "../helpers/knowledge-page-world.js";
import { closeStore, openStore } from "../helpers/session-paths-world.js";

const HISTORIES = Number(process.env.PAGE_HISTORIES ?? 100);
const FROM = Number(process.env.PAGE_SEED ?? 0);
const STEPS = 40;
/** Each must have happened, so that the comparisons were not of an empty world. */
const KINDS = [
  "write session",
  "void",
  "restore",
  "retime",
  "status",
  "files",
  "title",
  "receipt",
  "delete session",
  "deleted for good",
  "link",
  "delete link",
  "write page",
  "save page",
  "mark checked",
  "retitle page",
  "import",
  "request",
  "request done",
  "delete page",
  "pause",
  "delete project",
  "reset",
  "reason 0",
  "reason 3",
  "reason 4",
  "late",
  "exactly two",
  "exactly three",
  "read usable",
  "read behind",
  "read rebuilding",
  "read skipped",
  "reminded",
  "not reminded",
  "reminder not told",
  "reminder told behind: true",
  "reminder told behind: false",
];

describe("the state of the Knowledge pages over random histories", () => {
  it("equals what the facts give, by whatever slices it got there", { timeout: 600_000 }, () => {
    const opened = openStore();
    const counts: Record<string, number> = {};
    try {
      for (let seed = FROM; seed < FROM + HISTORIES; seed += 1) {
        const history = new PageHistory(opened.db, KNOWLEDGE_PAGE_STATE, seed);
        try {
          for (let step = 0; step < STEPS; step += 1) history.step();
          history.finish();
        } catch (error) {
          throw new Error(`history ${seed}`, { cause: error });
        }
        for (const [kind, n] of Object.entries(history.counts)) counts[kind] = (counts[kind] ?? 0) + n;
      }
    } finally {
      closeStore(opened);
    }
    if (process.env.PAGE_COUNTS) writeFileSync(process.env.PAGE_COUNTS, JSON.stringify(counts));
    assert.deepStrictEqual(
      KINDS.filter((kind) => !counts[kind]),
      [],
    );
  });
});
