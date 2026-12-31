/*
 * A person writes on a Knowledge record that changed after their screen read it: what the web app sends, and that the
 * draft stays until its writer has seen the latest version. The API is the only stub.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord, ProjectListRecord, UpdateKnowledgeByPersonInput } from "@work-intelligence/core";
import { knowledgeSeenOf } from "../../../packages/core/src/index.js";
import { useDraftCopy } from "../../../apps/web/src/composables/useDraftCopy.js";
import { useKnowledgeActions } from "../../../apps/web/src/composables/useKnowledge.js";
import { useKnowledgeEditorConflict } from "../../../apps/web/src/composables/useKnowledgeEditorConflict.js";
import { useConfirmStore } from "../../../apps/web/src/stores/confirm.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { differingFields, knowledgeDraftText, knowledgeFormOf } from "../../../apps/web/src/utils/knowledge-form.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";

const showToast = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));

const item = {
  id: "k-1",
  projectId: "p-1",
  projectName: "Orchard",
  kind: "gotcha",
  title: "Gate",
  body: "The gate opens at dawn.",
  tags: ["gate"],
  references: ["docs/gate.md"],
  appliesTo: ["src/gate.ts"],
  status: "active",
  updatedAt: "2030-01-01T00:00:00.000Z",
  conventionWithdrawal: { at: "2030-01-01T00:00:00.000Z", by: "user", reason: "unmarked" },
} as KnowledgeRecord;
const { projectName: _named, ...unnamed } = item;
const latest = {
  ...unnamed,
  body: "The gate opens at noon.",
  updatedAt: "2030-01-02T00:00:00.000Z",
} as KnowledgeRecord;

type Answer = unknown | (() => never);
let harness: ReturnType<typeof createStoreHarness>;
let answers: Answer[];
const sent = () =>
  harness.calls
    .filter(({ method }) => method !== "GET")
    .map(({ body }) => body as UpdateKnowledgeByPersonInput & { confirmed?: boolean });
const conflict = (knowledge = latest) => ({ outcome: "version_conflict", reason: "Changed.", knowledge });
const updated = (knowledge = latest) => ({ outcome: "knowledge_updated", knowledge });
const lost = () => {
  throw new TypeError("The answer never came.");
};

beforeEach(() => {
  answers = [];
  harness = createStoreHarness(({ method }) => {
    if (method === "GET") return {};
    const answer = answers.shift();
    return typeof answer === "function" ? answer() : jsonResponse(answer);
  });
  showToast.mockReset();
  vi.spyOn(useProjectsStore(), "projects", "get").mockReturnValue([
    { id: "p-1", name: "Orchard", rootPath: "/orchard" } as ProjectListRecord,
  ]);
});

afterEach(async () => harness.cleanup());

const actions = () => useKnowledgeActions();
const WRITES = [
  { name: "confirm", run: () => actions().confirmKnowledge(item) },
  { name: "archive", run: () => actions().setKnowledgeStatus(item, "archived") },
  { name: "restore", run: () => actions().setKnowledgeStatus({ ...item, status: "archived" }, "active") },
  { name: "mark as a convention", run: () => actions().setKnowledgeConvention(item, true) },
  { name: "unmark a convention", run: () => actions().setKnowledgeConvention(item, false) },
  {
    name: "save the form",
    run: () => {
      if (!actions().knowledgeEditor.value) actions().openKnowledgeEditor(item);
      actions().knowledgeEditorForm.value.title = "Gate, renamed";
      return actions().saveKnowledge();
    },
  },
];

describe.each(WRITES)("$name", ({ name, run }) => {
  it("sends the record as the screen showed it, under an id of its own", async () => {
    answers = [updated(), updated()];
    await run();
    await run();
    const [first, second] = sent();
    const status = name === "restore" ? "archived" : "active";
    expect(first!.basedOn).toEqual(knowledgeSeenOf({ ...item, status }));
    expect(first!.operationId).toMatch(/^[0-9a-f-]{36}$/);
    expect(second!.operationId, "a second one, after an answer, is another operation").not.toBe(first!.operationId);
  });

  it("is sent again under the same id when its answer was lost", async () => {
    answers = [lost, updated()];
    await run();
    await run();
    const [first, second] = sent();
    expect(second).toEqual(first);
  });

  it("claims no success for a record that changed first", async () => {
    answers = [conflict()];
    await run();
    const said = showToast.mock.calls.map(([text]) => text as string);
    expect(said).toEqual(name === "save the form" ? [] : [t("knowledge.changedSinceRead")]);
  });
});

describe("the Knowledge editor over a record that changed", () => {
  async function openedAndRefused(change: Partial<ReturnType<typeof knowledgeFormOf>>, now = latest) {
    const editor = actions();
    editor.openKnowledgeEditor(item);
    Object.assign(editor.knowledgeEditorForm.value, change);
    answers = [conflict(now)];
    await editor.saveKnowledge();
    return { ...editor, ...useKnowledgeEditorConflict() };
  }

  it("stays open with the draft as it was, and saves nothing over the change by a second press", async () => {
    const editor = await openedAndRefused({ title: "Gate, renamed" });
    const draft = { ...knowledgeFormOf(item), title: "Gate, renamed" };
    expect(editor.knowledgeEditorOpen.value).toBe(true);
    expect(editor.knowledgeEditorSaving.value).toBe(false);
    expect(editor.knowledgeEditorForm.value).toEqual(draft);
    expect(editor.newer.value).toEqual(latest);

    answers = [conflict()];
    await editor.saveKnowledge();
    expect(sent()[1]!.basedOn, "still what the writer has seen").toEqual(knowledgeSeenOf(item));
    expect(editor.knowledgeEditorForm.value).toEqual(draft);
  });

  it("sends the fields its writer changed, and no other", async () => {
    const editor = actions();
    editor.openKnowledgeEditor(item);
    Object.assign(editor.knowledgeEditorForm.value, { title: " Gate, renamed ", tags: "gate, wall" });
    answers = [updated()];
    await editor.saveKnowledge();
    const { operationId: _id, basedOn: _seen, projectRoot: _root, knowledgeId, ...changes } = sent()[0]!;
    expect([knowledgeId, changes]).toEqual([item.id, { title: "Gate, renamed", tags: ["gate", "wall"] }]);
  });

  it("closes without a request when nothing was changed", async () => {
    const editor = actions();
    editor.openKnowledgeEditor(item);
    editor.knowledgeEditorForm.value.body += "\n";
    await editor.saveKnowledge();
    expect([sent(), editor.knowledgeEditorOpen.value, showToast.mock.calls]).toEqual([[], false, []]);
  });

  it("asks for a choice in every field that differs, also one the writer never touched", async () => {
    const editor = await openedAndRefused({ title: "Gate, renamed" });
    editor.viewLatest();
    expect(editor.undecided.value).toEqual(["title", "body"]);
    expect(editor.knowledgeEditorForm.value.body, "nothing is merged by itself").toBe(item.body);

    editor.takeLatest("body");
    expect(editor.undecided.value).toEqual(["title"]);
    editor.decide("title");
    expect(editor.knowledgeEditorForm.value).toMatchObject({ title: "Gate, renamed", body: latest.body });

    answers = [updated()];
    await editor.saveKnowledge();
    expect(sent().at(-1)).toMatchObject({ title: "Gate, renamed", basedOn: knowledgeSeenOf(latest) });
    expect(sent().at(-1), "the latest body was taken, so none is sent").not.toHaveProperty("body");
    expect(editor.knowledgeEditorOpen.value).toBe(false);
  });

  it("gives the draft back, and then rests on what it rested on before", async () => {
    const editor = await openedAndRefused({ body: "The gate stays shut." });
    editor.viewLatest();
    editor.takeLatest("body");
    editor.restoreDraft();
    expect(editor.knowledgeEditorForm.value.body).toBe("The gate stays shut.");
    expect(editor.newer.value).toMatchObject(latest);
    expect([editor.viewed.value, editor.undecided.value]).toEqual([false, []]);
    answers = [conflict()];
    await editor.saveKnowledge();
    expect(sent().at(-1)!.basedOn).toEqual(knowledgeSeenOf(item));
  });

  it.each([true, false])("asks before it drops what was typed after the latest version came: %s", async (dropped) => {
    const editor = await openedAndRefused({ body: "The gate stays shut." });
    editor.viewLatest();
    editor.takeLatest("body");
    editor.knowledgeEditorForm.value.body = "Both, joined by hand.";
    const restored = editor.restoreDraft();
    const asked = useConfirmStore();
    expect(asked.pending?.title).toBe(t("presentation.discard"));
    asked.settle(dropped);
    await restored;
    expect(editor.knowledgeEditorForm.value.body).toBe(dropped ? "The gate stays shut." : "Both, joined by hand.");
    expect(editor.viewed.value).toBe(!dropped);
  });

  it("starts over when the record changed again while its writer was choosing", async () => {
    const editor = await openedAndRefused({ title: "Gate, renamed" });
    editor.viewLatest();
    editor.takeLatest("body");
    editor.decide("title");
    answers = [conflict({ ...latest, tags: ["night"] })];
    await editor.saveKnowledge();
    editor.viewLatest();
    expect(editor.undecided.value).toEqual(["title", "tags"]);
  });

  it("puts a status only the other side changed up for a choice, and sends the one kept", async () => {
    const editor = await openedAndRefused({ title: "Gate, renamed" }, { ...latest, status: "archived" });
    editor.viewLatest();
    expect(editor.undecided.value).toContain("status");
    for (const field of [...editor.undecided.value]) editor.decide(field);
    answers = [updated()];
    await editor.saveKnowledge();
    expect(sent().at(-1)).toMatchObject({ status: "active" });
  });

  it("has nothing left to choose when both sides wrote the same", async () => {
    const editor = await openedAndRefused({ body: `${latest.body}\n` });
    editor.viewLatest();
    expect([editor.undecided.value, editor.nothingLeft.value]).toEqual([[], true]);
  });

  it("keeps the project's name, and forgets the conflict once closed", async () => {
    const editor = await openedAndRefused({ title: "Gate, renamed" });
    editor.viewLatest();
    expect(editor.knowledgeEditor.value?.projectName).toBe("Orchard");
    editor.closeKnowledgeEditor();
    editor.openKnowledgeEditor(item);
    expect([editor.newer.value, editor.viewed.value, editor.undecided.value]).toEqual([null, false, []]);
  });
});

describe("a draft as text", () => {
  const form = knowledgeFormOf(item);

  it("holds every field, by the name its control has", () => {
    const text = knowledgeDraftText({ ...form, status: "archived" });
    for (const part of [t("knowledge.title"), item.title, item.body, "gate", "docs/gate.md", "src/gate.ts"]) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain("archived");
  });

  it("differs only where a save would store something else", () => {
    expect(differingFields(form, { ...form, tags: " gate ,", references: "docs/gate.md\n" })).toEqual([]);
    expect(differingFields(form, { ...form, tags: "gate, wall", status: "archived" })).toEqual(["status", "tags"]);
  });

  it("is copied, or shown to be selected where there is no clipboard", async () => {
    const { copyDraft, copyFallback } = useDraftCopy(() => "Draft.");
    vi.stubGlobal("navigator", {});
    await copyDraft();
    expect([copyFallback.value, showToast.mock.calls]).toEqual(["Draft.", []]);
    const writeText = vi.fn();
    vi.stubGlobal("navigator", { clipboard: { writeText } });
    await copyDraft();
    expect(writeText).toHaveBeenCalledWith("Draft.");
    expect([copyFallback.value, showToast.mock.calls]).toEqual(["", [[t("knowledge.draftCopied"), "success"]]]);
  });
});
