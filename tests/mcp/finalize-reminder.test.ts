import { describe, expect, it } from "vitest";
import { join, resolve } from "node:path";
import {
  compactedSessionReminder,
  findTrackedRoot,
  lacksChangeStatuses,
  missingStartedAtReason,
  REMINDER,
  reminderFor,
  reminderWithStart,
  responseForClaudeHook,
  summarizeTranscript,
  type ReminderDeps,
} from "../../apps/mcp/src/finalize-reminder-core.js";

const tool = (name: string) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name }] } });
const toolWithInput = (name: string, input: Record<string, unknown>) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", name, input }] } });
const text = (value: string) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "text", text: value }] } });
const typed = (value: string, timestamp: string) =>
  JSON.stringify({ type: "user", timestamp, message: { content: value } });
const toolResult = (timestamp: string) =>
  JSON.stringify({ type: "user", timestamp, message: { content: [{ type: "tool_result", content: "ok" }] } });
const FINALIZE = "mcp__work-intelligence__work_finalize_session";
const FINALIZE_DISPATCHER = "mcp__work-intelligence__work_write_idempotent";
const finalizeCall = (id: string) =>
  JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: FINALIZE }] } });
const finalizeDispatcherCall = (id: string, operation = "work_finalize_session") =>
  JSON.stringify({
    type: "assistant",
    message: {
      content: [
        {
          type: "tool_use",
          id,
          name: FINALIZE_DISPATCHER,
          input: { operation, arguments: {} },
        },
      ],
    },
  });
const finalizeResult = (id: string, content: unknown, isError = false) =>
  JSON.stringify({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: id, content, ...(isError ? { is_error: true } : {}) }] },
  });
const saved = JSON.stringify({ outcome: "finalized", duplicate: false, session: { id: "session-1" } });
const PROJECT_ROOT = resolve("Users", "me", "apiary");
const PROJECT_SRC = join(PROJECT_ROOT, "src");
const EXTERNAL_MEMORY = resolve("Users", "me", ".claude", "memory.md");

function deps(transcript: string[], roots = [PROJECT_ROOT]): ReminderDeps & { marked: string[] } {
  const marked: string[] = [];
  return {
    marked,
    readTranscript: () => transcript.join("\n"),
    trackedRoots: async () => roots,
    realpath: (path) => path,
    markOnce: (key) => {
      if (marked.includes(key)) {
        return false;
      }
      marked.push(key);
      return true;
    },
  };
}

const input = { session_id: "s1", transcript_path: "/t.jsonl", cwd: PROJECT_SRC };
// What Claude Code appends when it compacts: earlier entries stay in the file, followed by a boundary and a summary.
const compactBoundary = JSON.stringify({
  type: "system",
  subtype: "compact_boundary",
  content: "Conversation compacted",
  timestamp: "2026-09-27T01:00:00.000Z",
  compactMetadata: { trigger: "auto", preTokens: 160000 },
});
const compactSummary = JSON.stringify({
  type: "user",
  isCompactSummary: true,
  isVisibleInTranscriptOnly: true,
  timestamp: "2026-09-27T01:00:01.000Z",
  message: { role: "user", content: "This session is being continued from a previous conversation…" },
});
const hookEvent = (hook_event_name: string, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ ...input, hook_event_name, ...extra });

describe("finalize reminder hook", () => {
  it("reports when the current segment began: the first typed message after the last save", async () => {
    const d = deps([
      typed("first task", "2026-09-27T00:10:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      tool(FINALIZE),
      toolResult("2026-09-27T00:20:00.000Z"),
      typed("second task", "2026-09-27T00:33:14.278Z"),
      typed("a follow-up in the same segment", "2026-09-27T00:40:00.000Z"),
      toolWithInput("Write", { file_path: join(PROJECT_SRC, "queen.ts") }),
    ]);
    expect(summarizeTranscript(d.readTranscript("")).segmentStartedAt).toBe("2026-09-27T00:33:14.278Z");
    const reminder = await reminderFor(input, d);
    expect(reminder).toBe(reminderWithStart("2026-09-27T00:33:14.278Z"));
    expect(reminder).toContain("2026-09-27T00:33:14.278Z");
    expect(reminder).toContain("startedAt");
  });

  it("counts a save only when its result succeeded, so a rejected save keeps the segment open", async () => {
    const d = deps([
      typed("task", "2026-09-27T01:00:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      finalizeCall("rejected"),
      finalizeResult("rejected", JSON.stringify({ error: "Invalid finalize payload." }), true),
      finalizeCall("conflict"),
      finalizeResult("conflict", JSON.stringify({ outcome: "idempotency_conflict" })),
      typed("while retrying", "2026-09-27T01:30:00.000Z"),
    ]);
    const summary = summarizeTranscript(d.readTranscript(""));
    expect(summary.lastFinalize).toBe(-1);
    expect(summary.segmentStartedAt).toBe("2026-09-27T01:00:00.000Z");
    expect(await reminderFor(input, d)).toBe(reminderWithStart("2026-09-27T01:00:00.000Z"));
  });

  it("starts a new segment after a successful save, with text-block results too", async () => {
    const d = deps([
      typed("first", "2026-09-27T01:00:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      finalizeCall("ok"),
      finalizeResult("ok", [{ type: "text", text: saved }]),
      typed("second", "2026-09-27T02:00:00.000Z"),
    ]);
    const summary = summarizeTranscript(d.readTranscript(""));
    expect(summary.lastFinalize).toBeGreaterThan(-1);
    expect(summary.segmentStartedAt).toBe("2026-09-27T02:00:00.000Z");
    expect(await reminderFor(input, d)).toBeNull();
  });

  it("recognizes finalize routed through the idempotent-write dispatcher and only closes the segment on success", async () => {
    const d = deps([
      typed("first", "2026-09-27T01:00:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      finalizeDispatcherCall("wrong-operation", "work_update_session_summary"),
      finalizeResult("wrong-operation", [{ type: "text", text: saved }]),
      finalizeDispatcherCall("failed-dispatch"),
      finalizeResult("failed-dispatch", JSON.stringify({ error: "Invalid finalize payload." }), true),
      finalizeDispatcherCall("saved-dispatch"),
      finalizeResult("saved-dispatch", [{ type: "text", text: saved }]),
      typed("second", "2026-09-27T02:00:00.000Z"),
    ]);
    const summary = summarizeTranscript(d.readTranscript(""));
    expect(summary.lastFinalize).toBeGreaterThan(-1);
    expect(summary.segmentStartedAt).toBe("2026-09-27T02:00:00.000Z");
  });

  it("falls back to the plain reminder when no typed message has a usable timestamp", async () => {
    const d = deps([
      toolResult("2026-09-27T00:20:00.000Z"),
      JSON.stringify({
        type: "user",
        isMeta: true,
        timestamp: "2026-09-27T00:21:00.000Z",
        message: { content: "meta" },
      }),
      typed("no timestamp", "not a date"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
    ]);
    expect(summarizeTranscript(d.readTranscript("")).segmentStartedAt).toBeUndefined();
    expect(await reminderFor(input, d)).toBe(REMINDER);
  });

  it("states a start time only for a transcript time that reads as a stored instant (r7i H9)", async () => {
    for (const timestamp of ["0000-01-01T00:00:00+01:00", "2026-02-30T00:00:00.000Z"]) {
      const d = deps([typed("task", timestamp), toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") })]);
      expect(summarizeTranscript(d.readTranscript("")).segmentStartedAt, timestamp).toBeUndefined();
      expect(await reminderFor(input, d), timestamp).toBe(REMINDER);
    }
    const d = deps([
      typed("task", "2026-09-27T09:00:00+08:00"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
    ]);
    expect(summarizeTranscript(d.readTranscript("")).segmentStartedAt).toBe("2026-09-27T01:00:00.000Z");
  });

  it("states no start when the segment's first message has a time without a zone, not a later message's (M2)", async () => {
    const edit = toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") });
    const d = deps([typed("task", "2026-12-04T09:00:00"), typed("more", "2026-12-04T11:30:00.000Z"), edit]);
    expect(summarizeTranscript(d.readTranscript("")).segmentStartedAt).toBeUndefined();
    expect(await reminderFor(input, d)).toBe(REMINDER);
    // The next segment, after a save, starts at its own first message.
    const next = deps([
      typed("task", "2026-12-04T09:00:00"),
      finalizeCall("f1"),
      finalizeResult("f1", saved),
      typed("again", "2026-12-04T12:00:00.000Z"),
      typed("later", "2026-12-04T13:00:00.000Z"),
      edit,
    ]);
    expect(summarizeTranscript(next.readTranscript("")).segmentStartedAt).toBe("2026-12-04T12:00:00.000Z");
  });

  it("reminds once when files changed after the last save in a tracked project", async () => {
    const d = deps([
      tool("Read"),
      tool(FINALIZE),
      text("more work"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "index.ts") }),
    ]);
    expect(await reminderFor(input, d)).toBe(REMINDER);
    expect(await reminderFor(input, d)).toBeNull();
  });

  it("reminds again for a new stretch of work after the next save", async () => {
    const transcript = [toolWithInput("Write", { file_path: join(PROJECT_SRC, "new.ts") })];
    const d = deps(transcript);
    expect(await reminderFor(input, d)).toBe(REMINDER);
    transcript.push(tool(FINALIZE), toolWithInput("Edit", { file_path: join(PROJECT_SRC, "new.ts") }));
    expect(await reminderFor(input, d)).toBe(REMINDER);
  });

  it("stays quiet when saved, nothing changed, untracked, or already continuing from a reminder", async () => {
    expect(
      await reminderFor(
        input,
        deps([toolWithInput("Edit", { file_path: join(PROJECT_SRC, "index.ts") }), tool(FINALIZE)]),
      ),
    ).toBeNull();
    expect(await reminderFor(input, deps([tool("Read"), tool("Bash")]))).toBeNull();
    expect(
      await reminderFor(
        { ...input, cwd: resolve("Users", "me", "apiary-tools") },
        deps([toolWithInput("Edit", { file_path: resolve("Users", "me", "apiary-tools", "index.ts") })]),
      ),
    ).toBeNull();
    expect(
      await reminderFor(
        { ...input, stop_hook_active: true },
        deps([toolWithInput("Edit", { file_path: join(PROJECT_SRC, "index.ts") })]),
      ),
    ).toBeNull();
    expect(
      await reminderFor(
        { cwd: PROJECT_ROOT },
        deps([toolWithInput("Edit", { file_path: join(PROJECT_ROOT, "index.ts") })]),
      ),
    ).toBeNull();
  });

  it("ignores edits outside tracked roots but still reminds when any edited file is inside", async () => {
    const outside = deps([toolWithInput("Edit", { file_path: EXTERNAL_MEMORY })]);
    expect(await reminderFor(input, outside)).toBeNull();
    expect(outside.marked).toEqual([]);

    const mixed = deps([
      toolWithInput("Edit", { file_path: EXTERNAL_MEMORY }),
      toolWithInput("Write", { file_path: join(PROJECT_SRC, "index.ts") }),
    ]);
    expect(await reminderFor(input, mixed)).toBe(REMINDER);
  });

  it("uses NotebookEdit notebook_path and fails open when an edit path is unavailable", async () => {
    expect(
      await reminderFor(
        input,
        deps([toolWithInput("NotebookEdit", { notebook_path: join(PROJECT_ROOT, "analysis.ipynb") })]),
      ),
    ).toBe(REMINDER);
    const missingPath = deps([tool("Edit")]);
    expect(await reminderFor(input, missingPath)).toBeNull();
    expect(missingPath.marked).toEqual([]);
  });

  it("ignores malformed transcript lines", async () => {
    expect(
      summarizeTranscript(
        `not json\n${toolWithInput("Edit", { file_path: join(PROJECT_SRC, "index.ts") })}\n{"type":"user"}`,
      ),
    ).toEqual({
      lastEdit: 1,
      lastFinalize: -1,
      editedFiles: [],
    });
  });

  it("asks the compaction summary to keep the start time and changed files, without blocking or marking", async () => {
    const d = deps([
      typed("task", "2026-09-27T00:10:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      toolWithInput("Write", { file_path: "../README.md" }),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      toolWithInput("Edit", { file_path: EXTERNAL_MEMORY }),
    ]);
    const output = await responseForClaudeHook(
      hookEvent("PreCompact", { trigger: "auto", custom_instructions: null }),
      d,
    );
    expect(output).toBe(
      "摘要請保留：這段工作尚未保存 Work Intelligence 工作記錄；開始時間 2026-09-27T00:10:00.000Z；在記錄中專案改過的檔案：src/hive.ts、README.md。完成後要依 work-intelligence skill 保存。",
    );
    // Plain text, never a block decision: blocking would skip or fail the compaction.
    expect(output).not.toContain("decision");
    expect(d.marked).toEqual([]);
    expect(await responseForClaudeHook(hookEvent("PreCompact", { trigger: "manual" }), d)).toBe(output);
    expect(await responseForClaudeHook(hookEvent("Stop"), d)).toContain('"decision":"block"');
  });

  it("restores the unsaved reminder after a compaction, counting work before the compact boundary", async () => {
    const d = deps([
      typed("task", "2026-09-27T00:10:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      compactBoundary,
      compactSummary,
    ]);
    const output = await responseForClaudeHook(hookEvent("SessionStart", { source: "compact" }), d);
    const additionalContext = compactedSessionReminder("2026-09-27T00:10:00.000Z", ["src/hive.ts"]);
    expect(output).toBe(JSON.stringify({ hookSpecificOutput: { hookEventName: "SessionStart", additionalContext } }));
    expect(additionalContext).toContain("startedAt");
    expect(additionalContext).toContain("src/hive.ts");
    expect(d.marked).toEqual([]);
    for (const source of ["startup", "resume", "clear"]) {
      expect(await responseForClaudeHook(hookEvent("SessionStart", { source }), d)).toBeNull();
    }
  });

  it("does not treat the compaction summary as the first message of a new segment", async () => {
    const d = deps([
      typed("task", "2026-09-27T00:10:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      finalizeCall("save-1"),
      finalizeResult("save-1", saved),
      compactBoundary,
      compactSummary,
      typed("next task", "2026-09-27T01:05:00.000Z"),
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "queen.ts") }),
    ]);
    expect(await responseForClaudeHook(hookEvent("PreCompact"), d)).toBe(
      "摘要請保留：這段工作尚未保存 Work Intelligence 工作記錄；開始時間 2026-09-27T01:05:00.000Z；在記錄中專案改過的檔案：src/queen.ts。完成後要依 work-intelligence skill 保存。",
    );
  });

  it("stays silent at compaction when the work was saved, nothing changed, or the project is untracked", async () => {
    const savedWork = deps([
      toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }),
      finalizeCall("save-1"),
      finalizeResult("save-1", saved),
      compactBoundary,
      compactSummary,
    ]);
    const noEdits = deps([typed("question", "2026-09-27T00:10:00.000Z"), text("answer")]);
    const untracked = deps([toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") })], []);
    for (const d of [savedWork, noEdits, untracked]) {
      expect(await responseForClaudeHook(hookEvent("PreCompact"), d)).toBeNull();
      expect(await responseForClaudeHook(hookEvent("SessionStart", { source: "compact" }), d)).toBeNull();
    }
    const unreadable = {
      ...deps([]),
      readTranscript: () => {
        throw new Error("EACCES");
      },
    };
    expect(await responseForClaudeHook(hookEvent("PreCompact"), unreadable)).toBeNull();
    expect(await responseForClaudeHook("not json", unreadable)).toBeNull();
    expect(await responseForClaudeHook(hookEvent("Notification"), unreadable)).toBeNull();
  });

  it("lists at most 30 changed files, strips control characters, and stays far below the 10,000-character cap", async () => {
    const lines = [typed("task", "2026-09-27T00:10:00.000Z")];
    for (let index = 0; index < 45; index += 1) {
      lines.push(toolWithInput("Write", { file_path: join(PROJECT_SRC, `${"deep/".repeat(60)}file-${index}.ts`) }));
    }
    lines.push(toolWithInput("Write", { file_path: join(PROJECT_SRC, "evil\u202e\u0007name\n.ts") }));
    const output = (await responseForClaudeHook(hookEvent("PreCompact"), deps(lines))) ?? "";
    expect(output).toContain("等 46 個");
    expect(output.match(/file-\d+\.ts/g)).toHaveLength(30);
    expect(output.length).toBeLessThanOrEqual(8_000);
    expect(output).not.toContain(PROJECT_ROOT);
    expect([...output].some((char) => char.charCodeAt(0) < 0x20 || char === "\u202e")).toBe(false);

    const evil = await responseForClaudeHook(
      hookEvent("PreCompact"),
      deps([toolWithInput("Write", { file_path: join(PROJECT_SRC, "evil\u202e\u0007name\n.ts") })]),
    );
    expect(evil).toContain("src/evilname.ts");
  });

  it("keeps the Stop output shape for Stop events and for inputs without an event name", async () => {
    const transcript = [toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") })];
    const expected = JSON.stringify({
      decision: "block",
      reason: REMINDER,
      hookSpecificOutput: { hookEventName: "Stop", decision: "block", reason: REMINDER },
    });
    expect(await responseForClaudeHook(hookEvent("Stop"), deps(transcript))).toBe(expected);
    expect(await responseForClaudeHook(JSON.stringify(input), deps(transcript))).toBe(expected);
    expect(await responseForClaudeHook(hookEvent("Stop", { stop_hook_active: true }), deps(transcript))).toBeNull();
  });

  it("words the one existing pause to ask for change statuses, and never adds a pause for them", async () => {
    const transcript = [typed("start", "2026-09-27T01:00:00.000Z"), toolWithInput("Edit", { file_path: "/p/a.ts" })];
    const pre = (toolInput: unknown, d: ReturnType<typeof deps>) =>
      responseForClaudeHook(hookEvent("PreToolUse", { tool_name: FINALIZE, tool_input: toolInput }), d);
    const reason = (value: string | null) =>
      (JSON.parse(value ?? "null") as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput
        .permissionDecisionReason;

    const withFiles = reason(await pre({ changedFiles: ["src/a.ts"] }, deps(transcript)));
    expect(withFiles).toBe(missingStartedAtReason("2026-09-27T01:00:00.000Z", true));
    expect(withFiles).toContain("changedFileChanges");
    expect(reason(await pre({ changedFiles: [] }, deps(transcript)))).toBe(
      missingStartedAtReason("2026-09-27T01:00:00.000Z"),
    );
    expect(
      reason(
        await pre(
          { changedFiles: ["src/a.ts"], changedFileChanges: [{ path: "src/a.ts", status: "added" }] },
          deps(transcript),
        ),
      ),
    ).not.toContain("changedFileChanges");

    expect(
      await pre({ startedAt: "2026-09-27T00:50:00.000Z", changedFiles: ["src/a.ts"] }, deps(transcript)),
    ).toBeNull();
    expect(lacksChangeStatuses({ changedFiles: ["a"] })).toBe(true);
    expect(lacksChangeStatuses({})).toBe(false);
  });

  it("pauses a finalize without startedAt once per segment, with the observed start", async () => {
    const transcript = [typed("start", "2026-09-27T01:00:00.000Z"), toolWithInput("Edit", { file_path: "/p/a.ts" })];
    const pre = (toolName: string, toolInput: unknown, d: ReturnType<typeof deps>) =>
      responseForClaudeHook(hookEvent("PreToolUse", { tool_name: toolName, tool_input: toolInput }), d);
    const d = deps(transcript);
    const expected = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: missingStartedAtReason("2026-09-27T01:00:00.000Z"),
      },
    });

    expect(await pre("Edit", {}, d)).toBeNull();
    expect(await pre(FINALIZE, { startedAt: "2026-09-27T00:50:00.000Z" }, d)).toBeNull();
    expect(await pre(FINALIZE, { completedAt: "2026-09-27T01:50:00.000Z" }, d)).toBeNull();
    expect(await pre(FINALIZE_DISPATCHER, { operation: "work_search", arguments: {} }, d)).toBeNull();
    expect(
      await pre(FINALIZE_DISPATCHER, { operation: "work_finalize_session", arguments: { startedAt: "x" } }, d),
    ).toBeNull();
    expect(d.marked).toEqual([]);

    expect(await pre(FINALIZE_DISPATCHER, { operation: "work_finalize_session", arguments: {} }, d)).toBe(expected);
    expect(await pre(FINALIZE, {}, d)).toBeNull();
    expect(d.marked).toEqual(["pre:s1:-1"]);

    expect(await pre(FINALIZE, {}, deps(transcript, ["/elsewhere"]))).toBeNull();
    expect(await pre(FINALIZE, {}, deps([toolWithInput("Edit", { file_path: "/p/a.ts" })]))).toBeNull();
    expect(
      await pre(
        FINALIZE,
        {},
        {
          ...deps(transcript),
          readTranscript: () => {
            throw new Error("x");
          },
        },
      ),
    ).toBeNull();
  });

  it("matches project roots on whole path segments, case-insensitively on Windows", async () => {
    expect(findTrackedRoot("/Users/me/apiary", ["/Users/me/apiary/"])).toBe("/Users/me/apiary/");
    expect(findTrackedRoot("/Users/me/apiary2", ["/Users/me/apiary"])).toBeNull();
    expect(findTrackedRoot("c:\\users\\me\\apiary\\src", ["C:\\Users\\Me\\apiary"], "win32")).toBe(
      "C:\\Users\\Me\\apiary",
    );
    expect(findTrackedRoot("c:\\users\\me\\apiary", ["C:\\Users\\Me\\apiary"], "linux")).toBeNull();
  });

  it("prefers the most specific tracked root when roots are nested", async () => {
    expect(findTrackedRoot("/a/b/c", ["/a", "/a/b"])).toBe("/a/b");
    expect(findTrackedRoot("/a/b/c", ["/a/b", "/a"])).toBe("/a/b");
    expect(findTrackedRoot("/a/x", ["/a", "/a/b"])).toBe("/a");
    expect(findTrackedRoot("C:\\A\\B\\c", ["c:\\a", "C:\\a\\B\\"], "win32")).toBe("C:\\a\\B\\");
  });

  it("does not count an edit whose result is an error, but counts one with no result or no id", async () => {
    const editWithId = (id: string, name: string, path: string) =>
      JSON.stringify({
        type: "assistant",
        message: { content: [{ type: "tool_use", id, name, input: { file_path: path } }] },
      });
    const editResult = (id: string, isError: boolean) =>
      JSON.stringify({
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: id,
              content: isError ? "String to replace not found in file." : "The file has been updated.",
              ...(isError ? { is_error: true } : {}),
            },
          ],
        },
      });
    const scope = { cwd: PROJECT_SRC, roots: [PROJECT_ROOT], realpath: (path: string) => path };
    const failedOnly = summarizeTranscript(
      [editWithId("e1", "Edit", join(PROJECT_SRC, "hive.ts")), editResult("e1", true)].join("\n"),
      scope,
    );
    expect(failedOnly.lastEdit).toBe(-1);
    expect(failedOnly.editedFiles).toEqual([]);

    const mixed = summarizeTranscript(
      [
        editWithId("e1", "Edit", join(PROJECT_SRC, "hive.ts")),
        editResult("e1", true),
        editWithId("e2", "Write", join(PROJECT_SRC, "queen.ts")),
        editResult("e2", false),
        editWithId("e3", "MultiEdit", join(PROJECT_SRC, "drone.ts")),
      ].join("\n"),
      scope,
    );
    expect(mixed.editedFiles).toEqual(["src/queen.ts", "src/drone.ts"]);
    expect(mixed.lastEdit).toBe(3);

    const idless = summarizeTranscript(toolWithInput("Edit", { file_path: join(PROJECT_SRC, "hive.ts") }));
    expect(idless.lastEdit).toBe(1);
    const afterSave = summarizeTranscript(
      [
        editWithId("e1", "Edit", join(PROJECT_SRC, "hive.ts")),
        editResult("e1", false),
        finalizeCall("f1"),
        finalizeResult("f1", saved),
        editWithId("e2", "Edit", join(PROJECT_SRC, "hive.ts")),
        editResult("e2", true),
      ].join("\n"),
    );
    expect(afterSave.lastFinalize).toBeGreaterThan(afterSave.lastEdit);
    expect(
      await reminderFor(input, deps([editWithId("e1", "Edit", join(PROJECT_SRC, "hive.ts")), editResult("e1", true)])),
    ).toBeNull();
  });
});
