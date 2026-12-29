import { spawnSync } from "node:child_process";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  parseApplyPatchFilePaths,
  responseForCodexHook,
  type CodexReminderDeps,
} from "../../apps/mcp/src/codex-finalize-reminder-core.js";
import {
  compactedSessionReminder,
  isFileInTrackedRoots,
  missingStartedAtReason,
  REMINDER,
  reminderWithStart,
} from "../../apps/mcp/src/finalize-reminder-core.js";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const trackedCwd = join(repoRoot, "apps/mcp");
const finalizeTool = "mcp__work-intelligence__work_finalize_session";
const finalizeDispatcher = "mcp__work-intelligence__work_write_idempotent";
const finalizeDispatcherInput = { operation: "work_finalize_session", arguments: {} };

function createDeps(tracked = true, now = () => new Date("2026-09-27T01:00:00.000Z")) {
  const markers = new Set<string>();
  const contents = new Map<string, string>();
  const roots = tracked ? [repoRoot] : [];
  const deps: CodexReminderDeps = {
    isTrackedWorkspace: async () => tracked,
    hasTrackedFiles: async (cwd, filePaths) =>
      filePaths.some((filePath) => isFileInTrackedRoots(filePath, cwd, roots, (path) => path)),
    markerPaths: (sessionId) => ({
      dirty: `${sessionId}.dirty`,
      reminded: `${sessionId}.reminded`,
      segment: `${sessionId}.segment`,
      preDenied: `${sessionId}.pre-denied`,
    }),
    markerExists: (path) => markers.has(path),
    createMarker: (path) => {
      if (markers.has(path)) {
        return false;
      }
      markers.add(path);
      return true;
    },
    writeMarker: (path, content) => {
      if (markers.has(path)) {
        return false;
      }
      markers.add(path);
      contents.set(path, content);
      return true;
    },
    readMarker: (path) => contents.get(path),
    removeMarker: (path) => {
      contents.delete(path);
      return markers.delete(path);
    },
    now,
  };
  return { deps, markers };
}

function patch(...headers: string[]) {
  return { command: `*** Begin Patch\n${headers.join("\n")}\n*** End Patch` };
}

function postToolEvent(toolName: string, toolResponse?: unknown, toolInput?: unknown) {
  return JSON.stringify({
    session_id: "session-1",
    cwd: trackedCwd,
    hook_event_name: "PostToolUse",
    tool_name: toolName,
    ...(toolInput === undefined && toolName === "apply_patch"
      ? { tool_input: patch("*** Update File: ../../README.md") }
      : toolInput === undefined
        ? {}
        : { tool_input: toolInput }),
    tool_response: toolResponse,
  });
}

function sessionStartEvent(source: string) {
  return JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "SessionStart", source });
}

function stopEvent() {
  return JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "Stop" });
}

describe("Codex finalize reminder hook", () => {
  it("records when the segment began from the first prompt after a save and adds it to the reminder", async () => {
    let clock = new Date("2026-09-27T01:00:00.000Z");
    const { deps } = createDeps(true, () => clock);
    const prompt = () =>
      responseForCodexHook(
        JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "UserPromptSubmit" }),
        deps,
      );

    expect(await prompt()).toBe(
      JSON.stringify({
        hookSpecificOutput: {
          hookEventName: "UserPromptSubmit",
          additionalContext:
            "這個專案有在 Work Intelligence 記錄。這段工作的開始時間是 2026-09-27T01:00:00.000Z；之後保存工作記錄時請把 startedAt 設為 2026-09-27T01:00:00.000Z，completedAt 省略。",
        },
      }),
    );
    clock = new Date("2026-09-27T01:20:00.000Z");
    expect(await prompt()).toBeNull();
    await responseForCodexHook(postToolEvent("apply_patch"), deps);
    expect(await responseForCodexHook(stopEvent(), deps)).toBe(
      JSON.stringify({ decision: "block", reason: reminderWithStart("2026-09-27T01:00:00.000Z") }),
    );

    const saved = { content: [{ type: "text", text: JSON.stringify({ outcome: "finalized", session: { id: "s" } }) }] };
    await responseForCodexHook(postToolEvent(finalizeDispatcher, saved, finalizeDispatcherInput), deps);
    clock = new Date("2026-09-27T02:00:00.000Z");
    await prompt();
    await responseForCodexHook(postToolEvent("apply_patch"), deps);
    expect(await responseForCodexHook(stopEvent(), deps)).toBe(
      JSON.stringify({ decision: "block", reason: reminderWithStart("2026-09-27T02:00:00.000Z") }),
    );
  });

  it("states a start time only when the clock reads as a stored instant, and never a later prompt's (r7i H9, M2)", async () => {
    let clock = new Date(Date.UTC(10_000, 0, 1));
    const { deps } = createDeps(true, () => clock);
    const prompt = JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "UserPromptSubmit" });

    expect(await responseForCodexHook(prompt, deps)).toBeNull();
    clock = new Date("2026-09-27T02:30:00.000Z");
    expect(await responseForCodexHook(prompt, deps)).toBeNull();
    await responseForCodexHook(postToolEvent("apply_patch"), deps);
    expect(await responseForCodexHook(stopEvent(), deps)).toBe(JSON.stringify({ decision: "block", reason: REMINDER }));
  });

  it("pauses a finalize without startedAt once per segment, then lets it through", async () => {
    const { deps, markers } = createDeps(true);
    const prompt = JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "UserPromptSubmit" });
    const preTool = (toolName: string, toolInput: unknown) =>
      responseForCodexHook(
        JSON.stringify({
          session_id: "session-1",
          cwd: trackedCwd,
          hook_event_name: "PreToolUse",
          tool_name: toolName,
          tool_input: toolInput,
        }),
        deps,
      );

    expect(await preTool(finalizeTool, {})).toBeNull();
    await responseForCodexHook(prompt, deps);
    expect(await preTool("mcp__other__tool", {})).toBeNull();
    expect(await preTool(finalizeTool, { startedAt: "2026-09-27T00:30:00.000Z" })).toBeNull();
    expect(
      await preTool(finalizeDispatcher, { operation: "work_finalize_session", arguments: { completedAt: "x" } }),
    ).toBeNull();

    const denial = await preTool(finalizeDispatcher, finalizeDispatcherInput);
    expect(JSON.parse(denial ?? "")).toEqual({
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: "deny",
        permissionDecisionReason: missingStartedAtReason("2026-09-27T01:00:00.000Z"),
      },
    });
    expect(await preTool(finalizeDispatcher, finalizeDispatcherInput)).toBeNull();

    const saved = { content: [{ type: "text", text: JSON.stringify({ outcome: "finalized", session: { id: "s" } }) }] };
    await responseForCodexHook(postToolEvent(finalizeDispatcher, saved, finalizeDispatcherInput), deps);
    expect(markers.has("session-1.pre-denied")).toBe(false);
  });

  it("words its one pause to ask for change statuses when changedFiles come without them", async () => {
    const preTool = async (toolInput: unknown) => {
      const { deps } = createDeps(true);
      await responseForCodexHook(
        JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "UserPromptSubmit" }),
        deps,
      );
      return await responseForCodexHook(
        JSON.stringify({
          session_id: "session-1",
          cwd: trackedCwd,
          hook_event_name: "PreToolUse",
          tool_name: finalizeDispatcher,
          tool_input: toolInput,
        }),
        deps,
      );
    };
    const reason = (value: string | null) =>
      (JSON.parse(value ?? "null") as { hookSpecificOutput: { permissionDecisionReason: string } }).hookSpecificOutput
        .permissionDecisionReason;

    expect(
      reason(await preTool({ operation: "work_finalize_session", arguments: { changedFiles: ["src/a.ts"] } })),
    ).toBe(missingStartedAtReason("2026-09-27T01:00:00.000Z", true));
    expect(reason(await preTool(finalizeDispatcherInput))).toBe(missingStartedAtReason("2026-09-27T01:00:00.000Z"));
    expect(
      reason(
        await preTool({
          operation: "work_finalize_session",
          arguments: { changedFiles: ["src/a.ts"], changedFileChanges: [{ path: "src/a.ts", status: "added" }] },
        }),
      ),
    ).toBe(missingStartedAtReason("2026-09-27T01:00:00.000Z"));
  });

  it("keeps the segment open when a save fails, and ignores prompts outside tracked projects", async () => {
    const { deps, markers } = createDeps(true);
    await responseForCodexHook(
      JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "UserPromptSubmit" }),
      deps,
    );
    await responseForCodexHook(postToolEvent(finalizeTool, { isError: true, content: [] }), deps);
    expect(markers.has("session-1.segment")).toBe(true);

    const untracked = createDeps(false);
    await responseForCodexHook(
      JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "UserPromptSubmit" }),
      untracked.deps,
    );
    expect(untracked.markers.size).toBe(0);
  });

  it("does not mark the work unsaved when apply_patch failed", async () => {
    const { deps, markers } = createDeps();
    await responseForCodexHook(postToolEvent("apply_patch", { isError: true, content: [] }), deps);
    expect(markers.has("session-1.dirty")).toBe(false);
    expect(await responseForCodexHook(stopEvent(), deps)).toBeNull();
  });

  it("marks apply_patch edits and reminds only once until a successful finalize", async () => {
    const { deps, markers } = createDeps();
    expect(await responseForCodexHook(postToolEvent("apply_patch"), deps)).toBeNull();

    expect(JSON.parse((await responseForCodexHook(stopEvent(), deps)) ?? "{}")).toEqual({
      decision: "block",
      reason: REMINDER,
    });
    expect(await responseForCodexHook(stopEvent(), deps)).toBeNull();

    expect(await responseForCodexHook(postToolEvent(finalizeTool, { isError: true }), deps)).toBeNull();
    expect(markers.has("session-1.dirty")).toBe(true);
    expect(markers.has("session-1.reminded")).toBe(true);

    await responseForCodexHook(
      postToolEvent(
        finalizeDispatcher,
        { structuredContent: { outcome: "finalized", sessionId: "wrong-op" } },
        {
          operation: "work_update_session_summary",
          arguments: {},
        },
      ),
      deps,
    );
    expect(markers.has("session-1.dirty")).toBe(true);

    expect(
      await responseForCodexHook(
        postToolEvent(
          finalizeDispatcher,
          {
            structuredContent: { outcome: "finalized", sessionId: "saved-session" },
          },
          finalizeDispatcherInput,
        ),
        deps,
      ),
    ).toBeNull();
    expect(markers.size).toBe(0);

    expect(await responseForCodexHook(postToolEvent("apply_patch"), deps)).toBeNull();
    expect(JSON.parse((await responseForCodexHook(stopEvent(), deps)) ?? "{}")).toEqual({
      decision: "block",
      reason: REMINDER,
    });
  });

  it("does nothing for untracked workspaces", async () => {
    const { deps, markers } = createDeps(false);
    expect(await responseForCodexHook(postToolEvent("apply_patch"), deps)).toBeNull();
    expect(await responseForCodexHook(stopEvent(), deps)).toBeNull();
    expect(markers.size).toBe(0);
  });

  it("tracks only apply_patch paths inside a tracked root, including mixed patches", async () => {
    const outside = createDeps();
    expect(
      await responseForCodexHook(
        postToolEvent("apply_patch", undefined, patch("*** Update File: /tmp/agent-notes.md")),
        outside.deps,
      ),
    ).toBe(null);
    expect(outside.markers.size).toBe(0);
    expect(await responseForCodexHook(stopEvent(), outside.deps)).toBeNull();

    const mixed = createDeps();
    expect(
      await responseForCodexHook(
        postToolEvent(
          "apply_patch",
          undefined,
          patch("*** Update File: /tmp/agent-notes.md", "*** Add File: ../../README.md"),
        ),
        mixed.deps,
      ),
    ).toBeNull();
    expect(mixed.markers.has("session-1.dirty")).toBe(true);
    expect(JSON.parse((await responseForCodexHook(stopEvent(), mixed.deps)) ?? "{}")).toEqual({
      decision: "block",
      reason: REMINDER,
    });
  });

  it("parses add, update, delete, and move headers and fails open for incomplete patches", async () => {
    expect(
      parseApplyPatchFilePaths(
        patch(
          "*** Add File: src/new.ts",
          "*** Update File: src/old.ts",
          "*** Move to: src/renamed.ts",
          "*** Delete File: src/remove.ts",
        ),
      ),
    ).toEqual(["src/new.ts", "src/old.ts", "src/renamed.ts", "src/remove.ts"]);
    expect(parseApplyPatchFilePaths({ command: "*** Begin Patch\n*** Update File: src/a.ts" })).toBeNull();
    expect(parseApplyPatchFilePaths({ command: "not a patch" })).toBeNull();
  });

  it("restores the unsaved reminder with its start time after every compaction, but only when work is unsaved", async () => {
    const { deps } = createDeps();
    const compacted = () => responseForCodexHook(sessionStartEvent("compact"), deps);
    await responseForCodexHook(
      JSON.stringify({ session_id: "session-1", cwd: trackedCwd, hook_event_name: "UserPromptSubmit" }),
      deps,
    );
    expect(await compacted()).toBeNull();

    await responseForCodexHook(postToolEvent("apply_patch"), deps);
    const expected = JSON.stringify({
      hookSpecificOutput: {
        hookEventName: "SessionStart",
        additionalContext: compactedSessionReminder("2026-09-27T01:00:00.000Z"),
      },
    });
    expect(await compacted()).toBe(expected);
    expect(compactedSessionReminder("2026-09-27T01:00:00.000Z")).toContain("2026-09-27T01:00:00.000Z");
    expect(await responseForCodexHook(stopEvent(), deps)).not.toBeNull();
    expect(await compacted()).toBe(expected);
    expect(await responseForCodexHook(sessionStartEvent("startup"), deps)).toBeNull();
    expect(await responseForCodexHook(sessionStartEvent("resume"), deps)).toBeNull();

    const saved = { content: [{ type: "text", text: JSON.stringify({ outcome: "finalized", session: { id: "s" } }) }] };
    await responseForCodexHook(postToolEvent(finalizeDispatcher, saved, finalizeDispatcherInput), deps);
    expect(await compacted()).toBeNull();

    const untracked = createDeps(false);
    expect(await responseForCodexHook(sessionStartEvent("compact"), untracked.deps)).toBeNull();
  });

  it("passes malformed and unrelated hook input without blocking", async () => {
    const { deps } = createDeps();
    expect(await responseForCodexHook("not json", deps)).toBeNull();
    expect(await responseForCodexHook(JSON.stringify({ hook_event_name: "Other" }), deps)).toBeNull();
    expect(
      await responseForCodexHook(JSON.stringify({ hook_event_name: "Stop", stop_hook_active: true }), deps),
    ).toBeNull();
  });

  it.skipIf(process.platform !== "win32")(
    "runs the documented global command through cmd.exe from outside the repo",
    async () => {
      const script = join(repoRoot, "apps", "mcp", "dist", "codex-finalize-reminder.js");
      // Codex hands the command line to cmd.exe unescaped; mirror that instead of Node's argv quoting.
      const result = spawnSync("cmd.exe", ["/d", "/s", "/c", `node "${script}"`], {
        cwd: tmpdir(),
        input: "not json",
        encoding: "utf8",
        timeout: 15_000,
        windowsVerbatimArguments: true,
      });
      expect(result.stderr).toBe("");
      expect(result.status).toBe(0);
      expect(result.stdout).toBe("");
    },
    20_000,
  );
});
