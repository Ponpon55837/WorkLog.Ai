// adv-675 part 7 (H-2): the editor saves against the revision it read, offers the blocks the shared rules find, and
// says so when a save stored tags as text or was refused.
import { useQueryCache } from "@pinia/colada";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  isPrivateBlock,
  listItemsOfText,
  listTextOf,
  type WorkSessionRecord,
} from "../../../packages/core/src/index.js";
import { ApiError } from "../../../apps/web/src/api/transport.js";
import { useApi } from "../../../apps/web/src/composables/useApi.js";
import { useSessionEditor } from "../../../apps/web/src/composables/useSessionEditor.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { queryKeys } from "../../../apps/web/src/stores/query-keys.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { useToastsStore } from "../../../apps/web/src/stores/toasts.js";
import { createStoreHarness } from "../helpers/store-harness.js";

const session = {
  id: "session-1",
  projectId: "project-1",
  title: "Title",
  summary: "Plan <private>root pw</private> done",
  status: "finalized",
  executionStatus: "completed",
  completedAt: "2031-03-01T00:00:00.000Z",
  changedFiles: [],
  workSummary: {
    outcomes: ["A <private>x", "y</private> B"],
    scope: [],
    decisions: [],
    verification: [],
    nextSteps: [],
  },
  writeRevision: "db.4",
} as unknown as WorkSessionRecord;

describe("Session editor: private blocks and the revision a save is made against", () => {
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

  it("offers every whole block in the text the field will hold, a list as one text", () => {
    const editor = useSessionEditor();
    editor.openSessionEditor(session);
    const blocks = editor.sessionEditorPrivateBlocks.value;
    expect(blocks.map(({ field, start, end }) => ({ field, start, end }))).toEqual([
      { field: "summary", start: 5, end: 31 },
      { field: "workSummary.outcomes", start: 2, end: 24 },
    ]);
    const outcomes = listTextOf(listItemsOfText(editor.sessionEditorForm.value.sections.outcomes));
    expect(isPrivateBlock(outcomes, blocks[1]!.start, blocks[1]!.end)).toBe(true);
    // Space the list drops moves the offsets the same way on both sides.
    editor.sessionEditorForm.value.sections.outcomes = "  A <private>x  \n\n   y</private> B";
    expect(editor.sessionEditorPrivateBlocks.value[1]).toMatchObject({ start: 2, end: 24 });
  });

  it("a save carries the revision the editor read; a chosen block sends its field even when the text is unchanged", async () => {
    const save = vi
      .spyOn(useSessionsStore(), "saveSessionEdits")
      .mockResolvedValue({ outcome: "session_edits_saved" } as never);
    const editor = useSessionEditor();
    editor.openSessionEditor(session);
    editor.sessionEditorPrivateChoices.value = ["summary:5:31"];
    await editor.saveSessionEditor();
    expect(save).toHaveBeenCalledWith(
      expect.objectContaining({
        baseVersion: "db.4",
        summary: session.summary,
        privateBlocks: [{ field: "summary", start: 5, end: 31 }],
      }),
    );
    expect(save.mock.calls[0]![0]).not.toHaveProperty("workSummary");
  });

  describe("the other tab: a save refused as stale (L-2)", () => {
    const stale = () =>
      vi
        .spyOn(useSessionsStore(), "saveSessionEdits")
        .mockRejectedValue(
          new ApiError("conflict", 409, "conflict", { outcome: "session_edits_stale", currentVersion: "db.5" }),
        );
    // Another writer hid the block in the summary; the outcomes are as this editor read them.
    const latest = {
      ...session,
      summary: "Plan [REDACTED:private_block] done",
      writeRevision: "db.5",
    } as WorkSessionRecord;
    const read = (record: WorkSessionRecord) =>
      vi.spyOn(useApi().client, "getSessionDetail").mockResolvedValue({ session: record } as never);

    it("keeps what was typed in a field only this editor changed, and loads the rest; the next save is made on the new version", async () => {
      const save = stale();
      const reading = read(latest);
      const editor = useSessionEditor();
      editor.openSessionEditor(session);
      editor.sessionEditorForm.value.title = "Typo fixed";
      editor.sessionEditorPrivateChoices.value = ["workSummary.outcomes:2:24", "summary:5:31"];
      await editor.saveSessionEditor();
      expect(editor.sessionEditorError.value).toBe(t("session.editedElsewhere"));
      // One reading serves the form and everything else that shows the Session (part 10, item 5).
      expect(reading).toHaveBeenCalledTimes(1);
      expect(useQueryCache().getQueryData([...queryKeys.sessions.detail, session.id])).toEqual({ session: latest });
      expect(editor.sessionEditor.value?.writeRevision).toBe("db.5");
      expect(editor.sessionEditorForm.value.title).toBe("Typo fixed");
      // The summary this editor only showed is the stored one now: the text another writer hid is in no field.
      expect(editor.sessionEditorForm.value.summary).toBe(latest.summary);
      expect(JSON.stringify(editor.sessionEditorForm.value)).not.toContain("root pw");
      expect(editor.sessionEditorSetAside.value).toEqual([]);
      // A block chosen in a field whose text is the same stays chosen; one in a field that was replaced does not.
      expect(editor.sessionEditorPrivateChoices.value).toEqual(["workSummary.outcomes:2:24"]);
      save.mockResolvedValue({ outcome: "session_edits_saved" } as never);
      await editor.saveSessionEditor();
      const sent = save.mock.calls[1]![0];
      expect(sent).toMatchObject({ baseVersion: "db.5", title: "Typo fixed" });
      expect(sent).not.toHaveProperty("summary");
      expect(editor.sessionEditor.value).toBeNull();
    });

    it("sets aside what was typed in a field both changed: shown, not in the form, not sent", async () => {
      const save = stale();
      read(latest);
      const editor = useSessionEditor();
      editor.openSessionEditor(session);
      const typed = "Plan <private>root pw</private> done, twice";
      editor.sessionEditorForm.value.summary = typed;
      editor.sessionEditorForm.value.sections.scope = "Typed scope";
      await editor.saveSessionEditor();
      expect(editor.sessionEditorError.value).toBe(t("session.editedElsewhereSetAside"));
      expect(editor.sessionEditorSetAside.value).toEqual([{ label: t("session.summary"), text: typed }]);
      expect(editor.sessionEditorForm.value.summary).toBe(latest.summary);
      expect(editor.sessionEditorForm.value.sections.scope).toBe("Typed scope");
      save.mockResolvedValue({ outcome: "session_edits_saved" } as never);
      await editor.saveSessionEditor();
      expect(save.mock.calls[1]![0]).toMatchObject({ baseVersion: "db.5", workSummary: { scope: ["Typed scope"] } });
      expect(JSON.stringify(save.mock.calls[1]![0])).not.toContain("root pw");
    });

    it("a field both changed to the same text is set aside nowhere; opening the editor again clears what was set aside", async () => {
      stale();
      read(latest);
      const editor = useSessionEditor();
      editor.openSessionEditor(session);
      editor.sessionEditorForm.value.summary = latest.summary;
      await editor.saveSessionEditor();
      expect(editor.sessionEditorSetAside.value).toEqual([]);
      editor.sessionEditorForm.value.summary = "x";
      read({ ...latest, summary: "y", writeRevision: "db.6" } as WorkSessionRecord);
      await editor.saveSessionEditor();
      expect(editor.sessionEditorSetAside.value).toEqual([{ label: t("session.summary"), text: "x" }]);
      editor.openSessionEditor(session);
      expect(editor.sessionEditorSetAside.value).toEqual([]);
    });

    it("a block chosen in a field that was replaced is not chosen in the new text, even at the same place", async () => {
      stale();
      // Same length, same offsets, another block.
      read({ ...latest, summary: "Plan <private>other!!</private> done" } as WorkSessionRecord);
      const editor = useSessionEditor();
      editor.openSessionEditor(session);
      editor.sessionEditorPrivateChoices.value = ["summary:5:31"];
      await editor.saveSessionEditor();
      expect(editor.sessionEditorPrivateBlocks.value.map((block) => block.key)).toContain("summary:5:31");
      expect(editor.sessionEditorPrivateChoices.value).toEqual([]);
    });

    it("when the Session cannot be read again the form is left as typed, and a later save reads again", async () => {
      stale();
      const failing = vi.spyOn(useApi().client, "getSessionDetail").mockRejectedValue(new Error("offline"));
      const editor = useSessionEditor();
      editor.openSessionEditor(session);
      editor.sessionEditorForm.value.title = "Typo fixed";
      await editor.saveSessionEditor();
      expect(editor.sessionEditorError.value).toBe(t("session.editedElsewhereNotRead"));
      expect(editor.sessionEditorForm.value.title).toBe("Typo fixed");
      expect(editor.sessionEditor.value?.writeRevision).toBe("db.4");
      failing.mockResolvedValue({ session: latest } as never);
      await editor.saveSessionEditor();
      expect(editor.sessionEditorError.value).toBe(t("session.editedElsewhere"));
      expect(editor.sessionEditor.value?.writeRevision).toBe("db.5");
    });
  });

  it("a Session read without its revision is not saved over", async () => {
    const save = vi.spyOn(useSessionsStore(), "saveSessionEdits");
    const editor = useSessionEditor();
    editor.openSessionEditor({ ...session, writeRevision: undefined });
    editor.sessionEditorForm.value.title = "Typo fixed";
    await editor.saveSessionEditor();
    expect(save).not.toHaveBeenCalled();
    expect(editor.sessionEditorError.value).toBe(t("session.noVersionToSaveAgainst"));
  });

  it("tags the save stored as text are reported, not passed off as saved", async () => {
    vi.spyOn(useSessionsStore(), "saveSessionEdits").mockResolvedValue({
      outcome: "session_edits_saved",
      privateTagWarnings: { fields: ["summary"], unclosed: 1, stray: 1, message: "" },
    } as never);
    const showToast = vi.spyOn(useToastsStore(), "showToast");
    const editor = useSessionEditor();
    editor.openSessionEditor(session);
    editor.sessionEditorForm.value.summary = "Plan <private>another</private> done";
    await editor.saveSessionEditor();
    expect(showToast.mock.calls[0]![0]).toBe(t("session.privateTagsStoredAsText", { count: 2 }));
  });
});
