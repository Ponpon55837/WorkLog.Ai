import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkSessionRecord } from "../../../packages/core/src/index.js";
import { useSessionEditor } from "../../../apps/web/src/composables/useSessionEditor.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { useToastsStore } from "../../../apps/web/src/stores/toasts.js";
import { createStoreHarness } from "../helpers/store-harness.js";

const readable = {
  id: "session-1",
  projectId: "project-1",
  title: "Title",
  summary: "Summary",
  status: "finalized",
  executionStatus: "completed",
  completedAt: "2031-03-01T00:00:00.000Z",
  changedFiles: [],
  writeRevision: "db.4",
} as unknown as WorkSessionRecord;
const unreadable: WorkSessionRecord = { ...readable, unreadable: ["workSummary"] };

describe("Session editor over a five-part summary nobody can read", () => {
  let harness: ReturnType<typeof createStoreHarness>;
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { setTimeout, clearTimeout });
    harness = createStoreHarness();
  });
  afterEach(async () => {
    await harness.cleanup();
    vi.useRealTimers();
  });

  async function savedWith(
    session: WorkSessionRecord,
    edit: Partial<Record<"outcomes" | "title", string>>,
    answer = {},
  ) {
    const save = vi
      .spyOn(useSessionsStore(), "saveSessionEdits")
      .mockResolvedValue({ outcome: "session_edits_saved", ...answer } as never);
    const editor = useSessionEditor();
    editor.openSessionEditor(session);
    if (edit.outcomes) editor.sessionEditorForm.value.sections.outcomes = edit.outcomes;
    if (edit.title) editor.sessionEditorForm.value.title = edit.title;
    await editor.saveSessionEditor();
    return save.mock.calls[0]![0];
  }

  it("sends all five sections when one of them changed", async () => {
    expect((await savedWith(unreadable, { outcomes: "Written again" })).workSummary).toEqual({
      outcomes: ["Written again"],
      scope: [],
      decisions: [],
      verification: [],
      nextSteps: [],
    });
  });

  it("sends none of them when only the title changed", async () => {
    expect(await savedWith(unreadable, { title: "Another" })).not.toHaveProperty("workSummary");
  });

  it("sends only the changed section when the stored summary can be read", async () => {
    expect((await savedWith(readable, { outcomes: "Written again" })).workSummary).toEqual({
      outcomes: ["Written again"],
    });
  });

  it("says what was kept off the lists, beside tags stored as text", async () => {
    const kept = { items: 2, decisions: 1 };
    await savedWith(unreadable, { outcomes: "a" }, { keptUnlisted: kept, privateTagWarnings: { unclosed: 1 } });
    const message = useToastsStore().toasts.at(-1)!.message;
    expect(message).toContain(t("session.sessionUpdatedKept", kept));
    expect(message).toContain(t("session.privateTagsStoredAsText", { count: 1 }));
  });
});
