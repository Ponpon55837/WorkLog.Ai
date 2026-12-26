import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { plain, times, wide, wideName, type OperationCase, type World } from "./harness.js";
import { fullWorkSummary, seedMany, unregisteredPath } from "./shared.js";

// The requests made in the Web or by an Agent (report synthesis, metadata backfill) and the handoff import.

/** The stored requests name every source Session, so their size follows the history; 1,000 Sessions here. */
const HISTORY = 1_000;

export const history = (world: World) =>
  seedMany(world, HISTORY, () => ({
    completedAt: undefined,
    changedFiles: [],
    verification: { status: "not_run" },
  }));

const reportRequest = (world: World) => {
  const result = world.store.requestReportSynthesis({ period: "week" });
  if (result.outcome !== "report_synthesis_request") throw new Error(result.outcome);
  return result.request;
};

export const backfillRequest = (world: World) => {
  const result = world.store.requestMetadataBackfill({});
  if (result.outcome !== "metadata_backfill_request") throw new Error(result.outcome);
  return result.request;
};

/** Sessions whose previews and evidence are wide enough to fill a report page to its budget. */
const reportHistory = (world: World) =>
  seedMany(world, 40, () => ({
    completedAt: undefined,
    title: wide(300),
    summary: wide(20_000),
    workSummary: fullWorkSummary(),
  }));

const blocks = (count: number, sources: string[] = [], detail = 2_500) =>
  times(count, () => ({ title: wide(300), detail: plain(detail), sourceSessionIds: sources }));

const summary = (requestId: string, sourceSessionIds: string[], detail = 2_500) => ({
  requestId,
  title: wide(300),
  executiveSummary: wide(12_000),
  themes: blocks(30, [], detail),
  highlights: blocks(50, [], detail),
  verification: blocks(30, [], detail),
  comparison: blocks(30, [], detail),
  risks: blocks(50, [], detail),
  decisions: blocks(50, [], detail),
  nextSteps: blocks(50, [], detail),
  sourceSessionIds,
  generatedByAgent: wide(120),
  generatedByModel: wide(200),
  promptVersion: wide(120),
});

const HANDOFFS = 500;

export const handoffs = (world: World, count = HANDOFFS) => {
  const directory = join(world.root, ".openspec", "handoffs");
  mkdirSync(directory, { recursive: true });
  return times(count, (index) => {
    const name = `handoff-${index}.md`;
    writeFileSync(
      join(directory, name),
      `# Synthetic handoff ${index}\n\nStatus: complete\nRecorded date: 2026-01-02\n\n## Summary\n${plain(400)}\n`,
      "utf8",
    );
    return `.openspec/handoffs/${name}`;
  });
};

export const importArgs = (world: World, sourcePaths: string[]) => ({
  projectRoot: world.root,
  maxFiles: 500,
  sourcePaths,
});

export const update = (sessionId: string) => ({
  sessionId,
  changedFiles: ["src/b.ts"],
  verification: { status: "passed" },
});

export const requestCases: OperationCase[] = [
  {
    operation: "work_request_report_synthesis",
    input: `a week holding ${HISTORY} Sessions`,
    paths: [
      {
        name: "request created over the history, replayed by key",
        outcome: "report_synthesis_request",
        run: async (world) => {
          history(world);
          const args = { period: "week", idempotencyKey: wide(300) };
          await world.call("work_request_report_synthesis", args);
          return world.call("work_request_report_synthesis", args);
        },
      },
      unregisteredPath("work_request_report_synthesis", { period: "week" }),
    ],
  },
  {
    operation: "work_get_report_context",
    input: "maxCharacters 24,000, its largest",
    paths: [
      {
        name: "default budget",
        outcome: "report_context",
        run: (world) => {
          reportHistory(world);
          return world.call("work_get_report_context", { requestId: reportRequest(world).id });
        },
      },
      {
        name: "smallest budget, 12,000",
        outcome: "report_context",
        run: (world) => {
          reportHistory(world);
          return world.call("work_get_report_context", { requestId: reportRequest(world).id, maxCharacters: 12_000 });
        },
      },
      {
        name: "cancelled request",
        outcome: "report_synthesis_request_not_ready",
        run: (world) => {
          history(world);
          const request = reportRequest(world);
          world.store.cancelReportSynthesisRequest(request.id);
          return world.call("work_get_report_context", { requestId: request.id });
        },
      },
    ],
  },
  {
    operation: "work_save_report_summary",
    input: "290 blocks and executiveSummary 12,000, about 1.4 MB of the 1.5 MB request limit",
    paths: [
      {
        name: "summary saved, then replayed",
        outcome: "report_summary_saved",
        run: async (world) => {
          const ids = seedMany(world, 20, () => ({ completedAt: undefined }));
          const args = summary(reportRequest(world).id, ids);
          await world.call("work_save_report_summary", args);
          return world.call("work_save_report_summary", args);
        },
      },
      {
        name: "block sources missing from the top-level list",
        outcome: "report_summary_sources_incomplete",
        run: (world) => {
          // Sessions the request lists and the summary's top-level list lacks.
          const missing = seedMany(world, 100, () => ({ completedAt: undefined }));
          return world.call("work_save_report_summary", {
            ...summary(reportRequest(world).id, [], 1_000),
            themes: blocks(30, missing, 1_000),
          });
        },
      },
      {
        name: "block sources the request does not list",
        outcome: "report_summary_blocks_invalid",
        run: (world) => {
          seedMany(world, 1, () => ({ completedAt: undefined }));
          const unknown = times(100, (index) => `${index}-${plain(60)}`);
          return world.call("work_save_report_summary", {
            ...summary(reportRequest(world).id, [], 1_000),
            themes: blocks(30, unknown, 1_000),
          });
        },
      },
    ],
  },
  {
    operation: "work_retry_report_synthesis",
    input: `a cancelled request over ${HISTORY} Sessions`,
    paths: [
      {
        name: "new attempt",
        outcome: "report_synthesis_request_retried",
        run: (world) => {
          history(world);
          const request = reportRequest(world);
          world.store.cancelReportSynthesisRequest(request.id);
          return world.call("work_retry_report_synthesis", { requestId: request.id });
        },
      },
      {
        name: "unknown request",
        outcome: "not_found",
        run: (world) => world.call("work_retry_report_synthesis", { requestId: wide(200) }),
      },
    ],
  },
  {
    operation: "work_cancel_report_synthesis",
    input: `a request over ${HISTORY} Sessions`,
    paths: [
      {
        name: "cancelled, then cancelled again",
        outcome: "report_synthesis_request_cancelled",
        run: async (world) => {
          history(world);
          const args = { requestId: reportRequest(world).id };
          await world.call("work_cancel_report_synthesis", args);
          return world.call("work_cancel_report_synthesis", args);
        },
      },
      {
        name: "unknown request",
        outcome: "not_found",
        run: (world) => world.call("work_cancel_report_synthesis", { requestId: wide(200) }),
      },
    ],
  },
  {
    operation: "work_request_metadata_backfill",
    input: `${HISTORY} Sessions with gaps`,
    paths: [
      {
        name: "request created, replayed by key",
        outcome: "metadata_backfill_request",
        run: async (world) => {
          history(world);
          const args = { idempotencyKey: wide(300) };
          await world.call("work_request_metadata_backfill", args);
          return world.call("work_request_metadata_backfill", args);
        },
      },
      unregisteredPath("work_request_metadata_backfill", {}),
    ],
  },
  {
    operation: "work_get_metadata_backfill_context",
    input: `${HISTORY} Sessions with gaps; the page is cut by the answer budget`,
    paths: [
      {
        name: "first page",
        outcome: "metadata_backfill_context",
        run: (world) => {
          history(world);
          return world.call("work_get_metadata_backfill_context", { requestId: backfillRequest(world).id });
        },
      },
      {
        name: "cancelled request",
        outcome: "metadata_backfill_request_not_ready",
        run: (world) => {
          history(world);
          const request = backfillRequest(world);
          world.store.cancelMetadataBackfillRequest(request.id);
          return world.call("work_get_metadata_backfill_context", { requestId: request.id });
        },
      },
    ],
  },
  {
    operation: "work_cancel_metadata_backfill",
    input: `a request over ${HISTORY} Sessions`,
    paths: [
      {
        name: "cancelled, then cancelled again",
        outcome: "metadata_backfill_request_cancelled",
        run: async (world) => {
          history(world);
          const args = { requestId: backfillRequest(world).id };
          await world.call("work_cancel_metadata_backfill", args);
          return world.call("work_cancel_metadata_backfill", args);
        },
      },
      {
        name: "unknown request",
        outcome: "not_found",
        run: (world) => world.call("work_cancel_metadata_backfill", { requestId: wide(200) }),
      },
    ],
  },
  {
    operation: "work_apply_metadata_backfill",
    input: "100 updates on Sessions with a 20,000 unit summary and a full workSummary",
    paths: [
      {
        name: "100 updated",
        outcome: "backfill_applied",
        run: (world) => {
          const ids = seedMany(world, 100, () => ({
            summary: wide(20_000),
            changedFiles: [],
            verification: { status: "not_run" },
          }));
          return world.call("work_apply_metadata_backfill", { updates: ids.map(update) });
        },
      },
      {
        name: "100 unknown Sessions",
        outcome: "backfill_applied",
        run: (world) =>
          world.call("work_apply_metadata_backfill", {
            updates: times(100, (index) => update(wideName(index))),
          }),
      },
      {
        name: "cancelled request",
        outcome: "metadata_backfill_request_not_ready",
        run: (world) => {
          history(world);
          const request = backfillRequest(world);
          world.store.cancelMetadataBackfillRequest(request.id);
          return world.call("work_apply_metadata_backfill", { requestId: request.id, updates: [update("s")] });
        },
      },
    ],
  },
  {
    operation: "work_import_handoffs",
    input: `${HANDOFFS} selected paths (maxFiles 500), each of at most 1,000 units`,
    paths: [
      {
        name: "100 handoffs imported",
        outcome: "imported",
        run: (world) => world.call("work_import_handoffs", importArgs(world, handoffs(world, 100))),
      },
      {
        name: "500 handoffs already imported",
        outcome: "imported",
        run: (world) => {
          const paths = handoffs(world);
          world.store.importHandoffs({
            ...importArgs(world, paths),
            handoffDirectory: ".openspec/handoffs",
            excludePaths: [],
          });
          return world.call("work_import_handoffs", importArgs(world, paths));
        },
      },
      {
        name: "500 paths outside the project",
        outcome: "imported",
        run: (world) =>
          world.call(
            "work_import_handoffs",
            importArgs(
              world,
              times(500, (index) => `../${index}-${plain(990)}`),
            ),
          ),
      },
      unregisteredPath("work_import_handoffs", { sourcePaths: [] }),
    ],
  },
];
