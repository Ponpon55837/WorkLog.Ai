import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SessionDetail, WorkSessionRecord } from "../../../packages/core/src/index.js";
import { useSessionEditor } from "../../../apps/web/src/composables/useSessionEditor.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { useSessionEditorStore, toForm } from "../../../apps/web/src/stores/session-editor.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import {
  hasVerificationGaps,
  sessionVerificationVisual,
  verificationStatus,
} from "../../../apps/web/src/utils/status.js";
import { sessionMarkdown } from "../../../apps/web/src/utils/session-markdown.js";
import { verificationGapChange } from "../../../apps/web/src/utils/verification-history.js";
import { createStoreHarness } from "../helpers/store-harness.js";

const baseSession = {
  id: "s1",
  title: "Add the widget",
  summary: "Built the widget.",
  completedAt: "2026-03-04T09:30:00.000Z",
  changedFiles: [],
} as unknown as WorkSessionRecord;

function sessionWith(verification: WorkSessionRecord["verification"]): WorkSessionRecord {
  return { ...baseSession, writeRevision: "db.1", verification };
}

describe("partial verification display", () => {
  it("is passed with at least one gap and nothing else", () => {
    expect(hasVerificationGaps(sessionWith({ status: "passed", gaps: ["Windows"] }))).toBe(true);
    expect(hasVerificationGaps(sessionWith({ status: "passed", gaps: [] }))).toBe(false);
    expect(hasVerificationGaps(sessionWith({ status: "passed" }))).toBe(false);
    expect(hasVerificationGaps(sessionWith({ status: "failed", gaps: ["Windows"] }))).toBe(false);
    expect(hasVerificationGaps(baseSession)).toBe(false);
  });

  it("swaps only the passed visual for the partially verified one", () => {
    expect(sessionVerificationVisual(sessionWith({ status: "passed", gaps: ["x"] }))).toMatchObject({
      tone: "attention",
      label: t("common.partiallyVerified"),
    });
    expect(sessionVerificationVisual(sessionWith({ status: "passed" }))).toBe(verificationStatus.passed);
    expect(sessionVerificationVisual(sessionWith({ status: "failed", gaps: ["x"] }))).toBe(verificationStatus.failed);
    expect(sessionVerificationVisual(baseSession)).toBe(verificationStatus.not_supplied);
  });
});

describe("gap changes of one Verification update", () => {
  type Side = WorkSessionRecord["verification"];
  const passed = (gaps?: string[]): Side => ({ status: "passed", ...(gaps ? { gaps } : {}) });
  const cases: Array<[string, Side, Side, object]> = [
    ["adds and removes", passed(["Safari"]), passed(["Windows"]), { added: ["Windows"], removed: ["Safari"] }],
    ["only adds", passed(["A"]), passed(["A", "B"]), { added: ["B"], removed: [] }],
    ["only removes", passed(["A", "B"]), passed(["B"]), { added: [], removed: ["A"] }],
    ["counts each copy of a repeated gap", passed(["A"]), passed(["A", "A"]), { added: ["A"], removed: [] }],
    ["ignores order and outer spaces", passed([" A ", "B"]), passed(["B", "A"]), { changed: false }],
    ["keeps undeclared on both sides quiet", passed(), passed(), { changed: false }],
    ["keeps an empty list on both sides quiet", passed([]), passed([]), { changed: false }],
    ["tells undeclared from none", passed(), passed([]), { before: "undeclared", after: "none", changed: true }],
    ["tells none from undeclared", passed([]), passed(), { before: "none", after: "undeclared", changed: true }],
    ["reads a missing previous value as undeclared", undefined, passed(["A"]), { before: "undeclared", added: ["A"] }],
    [
      "lists the gaps a status change dropped",
      passed(["A"]),
      { status: "in_progress" },
      { removed: ["A"], after: "undeclared", changed: true },
    ],
    [
      "treats failed like passed",
      { status: "failed", gaps: ["A"] },
      { status: "failed", gaps: ["B"] },
      { added: ["B"] },
    ],
  ];

  it.each(cases)("%s", (_name, previous, resulting, expected) => {
    expect(verificationGapChange({ previous, resulting: resulting! })).toMatchObject(expected);
  });
});

describe("Session Markdown with gaps", () => {
  const detail = (verification: WorkSessionRecord["verification"]): SessionDetail =>
    ({ session: sessionWith(verification), project: { name: "Sample" } }) as SessionDetail;

  it("labels the Session partially verified and lists each gap in its own section", () => {
    const markdown = sessionMarkdown(
      detail({ status: "passed", summary: "Unit tests", gaps: ["iOS 未測", "Safari 未測"] }),
    );

    expect(markdown).toContain(`- ${t("common.verification")}: ${t("common.partiallyVerified")} — Unit tests`);
    expect(markdown).toContain(`## ${t("session.verificationGaps")}\n- iOS 未測\n- Safari 未測`);
  });

  it("keeps the plain passed label and no section without gaps", () => {
    for (const verification of [{ status: "passed" as const }, { status: "passed" as const, gaps: [] }]) {
      const markdown = sessionMarkdown(detail(verification));
      expect(markdown).toContain(`- ${t("common.verification")}: ${t("common.passed")}`);
      expect(markdown).not.toContain(t("session.verificationGaps"));
    }
  });
});

describe("Session editor gaps", () => {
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

  async function save(session: WorkSessionRecord, edit: (form: ReturnType<typeof toForm>) => void) {
    const saveSessionEdits = vi
      .spyOn(useSessionsStore(), "saveSessionEdits")
      .mockResolvedValue({ outcome: "session_edits_saved" } as never);
    const editor = useSessionEditor();
    editor.openSessionEditor(session);
    edit(editor.sessionEditorForm.value);
    await editor.saveSessionEditor();
    return { saveSessionEdits, error: editor.sessionEditorError.value };
  }

  it("fills the form with one gap per line", () => {
    expect(toForm(sessionWith({ status: "passed", gaps: ["a", "b"] })).verificationGaps).toBe("a\nb");
    expect(toForm(sessionWith({ status: "passed", gaps: [] })).verificationGaps).toBe("");
  });

  it("sends trimmed gaps with passed and ignores blank lines", async () => {
    const { saveSessionEdits } = await save(sessionWith({ status: "passed" }), (form) => {
      form.verificationGaps = "  實機未測 \n\n Safari 未測";
    });

    expect(saveSessionEdits).toHaveBeenCalledWith(
      expect.objectContaining({ verification: { status: "passed", gaps: ["實機未測", "Safari 未測"] } }),
    );
  });

  it("does not save when the gaps are unchanged", async () => {
    const { saveSessionEdits } = await save(sessionWith({ status: "passed", gaps: ["a"] }), () => undefined);
    expect(saveSessionEdits).not.toHaveBeenCalled();
  });

  it("keeps an emptied list as [] when gaps were declared, and omits it when they never were", async () => {
    const declared = await save(sessionWith({ status: "passed", gaps: ["a"] }), (form) => {
      form.verificationGaps = "";
    });
    expect(declared.saveSessionEdits).toHaveBeenCalledWith(
      expect.objectContaining({ verification: { status: "passed", gaps: [] } }),
    );

    const never = await save(sessionWith({ status: "passed" }), (form) => {
      form.verificationSummary = "Checked.";
    });
    expect(never.saveSessionEdits).toHaveBeenCalledWith(
      expect.objectContaining({ verification: { status: "passed", summary: "Checked." } }),
    );
  });

  it("keeps the gaps when the status moves to in_progress or not_run", async () => {
    for (const status of ["in_progress", "not_run"] as const) {
      const { saveSessionEdits } = await save(sessionWith({ status: "passed", gaps: ["a"] }), (form) => {
        form.verificationStatus = status;
      });
      expect(saveSessionEdits.mock.lastCall?.[0].verification).toEqual({ status, gaps: ["a"] });
    }
  });

  it("does not clear the gaps of an in_progress or not_run Session when only the title changes", async () => {
    for (const status of ["in_progress", "not_run"] as const) {
      const { saveSessionEdits } = await save(sessionWith({ status, gaps: ["a"] }), (form) => {
        form.title = "Another title";
      });
      expect(saveSessionEdits.mock.lastCall?.[0]).not.toHaveProperty("verification");
    }
  });

  it("offers a private block written in the gaps of a not_run Session", () => {
    const editor = useSessionEditor();
    editor.openSessionEditor(sessionWith({ status: "not_run", gaps: ["<private>Fictional host</private>"] }));
    expect(editor.sessionEditorPrivateBlocks.value.map((block) => block.field)).toEqual(["verification.gaps"]);
  });

  it("refuses more than 10 gaps or a gap over 300 characters without saving", async () => {
    const many = await save(sessionWith({ status: "passed" }), (form) => {
      form.verificationGaps = Array.from({ length: 11 }, (_, index) => `gap ${index}`).join("\n");
    });
    expect(many.saveSessionEdits).not.toHaveBeenCalled();
    expect(many.error).toBe(
      t("common.listOverLimit", { field: t("session.verificationGaps"), items: "10", length: "300" }),
    );
    expect(useSessionEditorStore().sessionEditorSaving).toBe(false);

    const long = await save(sessionWith({ status: "passed" }), (form) => {
      form.verificationGaps = "a".repeat(301);
    });
    expect(long.saveSessionEdits).not.toHaveBeenCalled();
    expect(long.error).toBe(
      t("common.listOverLimit", { field: t("session.verificationGaps"), items: "10", length: "300" }),
    );
  });
});
