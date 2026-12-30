import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import {
  SEGMENT_OPENING_TOOLS,
  SegmentObserver,
  opensSegment,
  segmentObserverKey,
} from "../../apps/mcp/src/segment-observer.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

function clock(start: string) {
  let current = Date.parse(start);
  return {
    now: () => new Date(current),
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe("a checkout is one segment however its folder is spelled", () => {
  it("a link to the folder and the folder itself have one key", () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-segment-key-")));
    try {
      mkdirSync(join(base, "real"));
      symlinkSync(join(base, "real"), join(base, "link"));
      expect(segmentObserverKey(join(base, "link"))).toBe(segmentObserverKey(join(base, "real")));
      expect(segmentObserverKey(join(base, "real"))).toBe(join(base, "real"));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("a segment's key is the file system's own spelling of the folder (Windows key)", () => {
  it("two different folders have two keys", () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-segment-key-")));
    try {
      mkdirSync(join(base, "alpha"));
      mkdirSync(join(base, "beta"));
      expect(segmentObserverKey(join(base, "alpha"))).not.toBe(segmentObserverKey(join(base, "beta")));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("another spelling of the case is one key exactly when the file system says it is one folder", () => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-segment-key-")));
    try {
      mkdirSync(join(base, "Real"));
      const other = join(base, "real");
      const sameFolder = existsSync(other);
      expect(segmentObserverKey(other) === segmentObserverKey(join(base, "Real"))).toBe(sameFolder);
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });

  it("a folder that is not there keeps its absolute path, in the case it was written", () => {
    const missing = join(tmpdir(), "work-intelligence-segment-key-missing", "MixedCase");
    expect(segmentObserverKey(missing)).toBe(resolve(missing));
  });

  // Windows only: a case-sensitive folder (fsutil) holds `A` and `a` as two folders; judged by CI, skipped where it cannot be made.
  it.skipIf(process.platform !== "win32")("two folders that differ only in case are two keys", (context) => {
    const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-segment-key-")));
    try {
      try {
        execFileSync("fsutil.exe", ["file", "setCaseSensitiveInfo", base, "enable"], { stdio: "ignore" });
      } catch {
        context.skip();
        return;
      }
      mkdirSync(join(base, "A"));
      mkdirSync(join(base, "a"));
      expect(segmentObserverKey(join(base, "A"))).not.toBe(segmentObserverKey(join(base, "a")));
    } finally {
      rmSync(base, { recursive: true, force: true });
    }
  });
});

describe("segment observer", () => {
  it("keeps the first call time per project and ignores later calls", () => {
    const time = clock("2030-01-01T08:00:00.000Z");
    const observer = new SegmentObserver(time.now);

    observer.record("/fiction/alpha", "work_get_context");
    time.advance(60_000);
    observer.record("/fiction/alpha", "work_recall");

    expect(observer.peek("/fiction/alpha")).toEqual({ at: "2030-01-01T08:00:00.000Z", tool: "work_get_context" });
  });

  it("keeps projects independent and normalizes trailing separators", () => {
    const time = clock("2030-01-01T08:00:00.000Z");
    const observer = new SegmentObserver(time.now);

    observer.record("/fiction/alpha/", "work_recall");
    time.advance(1_000);
    observer.record("/fiction/beta", "work_search");
    observer.reset("/fiction/alpha");

    expect(segmentObserverKey("/fiction/alpha/")).toBe(segmentObserverKey("/fiction/alpha"));
    expect(observer.peek("/fiction/alpha")).toBeUndefined();
    expect(observer.peek("/fiction/beta")).toMatchObject({ tool: "work_search" });
  });

  it("starts a new segment after a reset", () => {
    const time = clock("2030-01-01T08:00:00.000Z");
    const observer = new SegmentObserver(time.now);
    observer.record("/fiction/alpha", "work_recall");
    observer.reset("/fiction/alpha");
    time.advance(3_600_000);

    observer.record("/fiction/alpha", "work_search");

    expect(observer.peek("/fiction/alpha")).toEqual({ at: "2030-01-01T09:00:00.000Z", tool: "work_search" });
  });

  it("remembers the last save time per project and bounds the entries", () => {
    const time = clock("2030-01-01T08:00:00.000Z");
    const observer = new SegmentObserver(time.now, 2);

    expect(observer.lastSaveAt("/fiction/alpha")).toBeUndefined();
    observer.reset("/fiction/alpha");
    time.advance(60_000);
    observer.reset("/fiction/beta");
    time.advance(60_000);
    observer.reset("/fiction/alpha");
    time.advance(60_000);
    observer.reset("/fiction/gamma");

    expect(observer.lastSaveAt("/fiction/alpha/")).toBe("2030-01-01T08:02:00.000Z");
    expect(observer.lastSaveAt("/fiction/beta")).toBeUndefined();
    expect(observer.lastSaveAt("/fiction/gamma")).toBe("2030-01-01T08:03:00.000Z");
  });

  it("drops the oldest project when the cap is reached", () => {
    const observer = new SegmentObserver(() => new Date("2030-01-01T08:00:00.000Z"), 2);

    observer.record("/fiction/one", "work_recall");
    observer.record("/fiction/two", "work_recall");
    observer.record("/fiction/three", "work_recall");

    expect(observer.peek("/fiction/one")).toBeUndefined();
    expect(observer.peek("/fiction/two")).toBeDefined();
    expect(observer.peek("/fiction/three")).toBeDefined();
  });

  it("captures the head commit only when a new entry is created, and survives a failing lookup", () => {
    const observer = new SegmentObserver();
    let lookups = 0;
    const head = () => {
      lookups += 1;
      return "a".repeat(40);
    };

    observer.record("/fiction/alpha", "work_get_context", head);
    observer.record("/fiction/alpha", "work_recall", head);
    observer.record("/fiction/beta", "work_recall", () => {
      throw new Error("no repository");
    });
    observer.record("/fiction/gamma", "work_recall");

    expect(lookups).toBe(1);
    expect(observer.peek("/fiction/alpha")?.head).toBe("a".repeat(40));
    expect(observer.peek("/fiction/beta")).toMatchObject({ tool: "work_recall" });
    expect(observer.peek("/fiction/beta")).not.toHaveProperty("head");
    expect(observer.peek("/fiction/gamma")).not.toHaveProperty("head");
  });
});

/** A new operation must be listed here on purpose: it either opens a segment (a read that means new work is starting) or it does not. */
const OPENS_SEGMENT = [
  "work_get_context",
  "work_recall",
  "work_search",
  "work_get_file_history",
  "work_get_project_status",
];
const DOES_NOT_OPEN_SEGMENT = [
  "work_finalize_session",
  "work_get_session",
  "work_list_outstanding_cleanup_requests",
  "work_request_outstanding_cleanup",
  "work_get_outstanding_cleanup_context",
  "work_submit_outstanding_cleanup_proposals",
  "work_request_agent_review",
  "work_get_agent_review_context",
  "work_submit_agent_review_verdicts",
  "work_list_sessions",
  "work_list_decisions",
  "work_list_outstanding_items",
  "work_resolve_outstanding_items",
  "work_update_session_metadata",
  "work_update_session_summary",
  "work_update_session_title",
  "work_update_session_work_summary",
  "work_void_session",
  "work_link_sessions",
  "work_void_evidence",
  "work_attach_evidence",
  "work_attach_diagram",
  "work_record_knowledge",
  "work_search_knowledge",
  "work_request_knowledge_candidates",
  "work_get_knowledge_candidate_context",
  "work_submit_knowledge_candidates",
  "work_update_knowledge",
  "work_get_knowledge_history",
  "work_request_knowledge_page_update",
  "work_get_knowledge_page_context",
  "work_save_knowledge_page",
  "work_mark_knowledge_page_checked",
  "work_get_graph",
  "work_get_graph_path",
  "work_get_report",
  "work_export_report",
  "work_request_report_synthesis",
  "work_list_report_synthesis_requests",
  "work_get_report_context",
  "work_save_report_summary",
  "work_retry_report_synthesis",
  "work_cancel_report_synthesis",
  "work_preview_metadata_backfill",
  "work_request_metadata_backfill",
  "work_list_metadata_backfill_requests",
  "work_get_metadata_backfill_context",
  "work_apply_metadata_backfill",
  "work_cancel_metadata_backfill",
  "work_preview_handoff_import",
  "work_import_handoffs",
];

describe("segment opening operations", () => {
  async function registeredOperations(): Promise<string[]> {
    const store = new WorkIntelligenceStore(":memory:");
    const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const index = (await client.readResource({ uri: "work-intelligence://agent/tool-contracts" })).contents[0];
      const text = index && "text" in index ? index.text : "";
      return [...text.matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1] ?? "");
    } finally {
      await client.close();
      store.close();
    }
  }

  it("decides explicitly for every registered operation", async () => {
    const registered = await registeredOperations();
    expect(registered.length).toBeGreaterThan(0);
    expect([...registered].sort()).toEqual([...OPENS_SEGMENT, ...DOES_NOT_OPEN_SEGMENT].sort());
  });

  it.each(OPENS_SEGMENT)("%s opens a segment", (operation) => {
    expect(opensSegment(operation)).toBe(true);
  });

  it.each(DOES_NOT_OPEN_SEGMENT)("%s does not open a segment", (operation) => {
    expect(opensSegment(operation)).toBe(false);
  });

  it("exposes exactly the opening reads", () => {
    expect([...SEGMENT_OPENING_TOOLS].sort()).toEqual([...OPENS_SEGMENT].sort());
  });
});
