import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeCandidate, KnowledgeRecord, ProjectListRecord, ProjectRecord } from "@work-intelligence/core";
import { outsideProjectMessage } from "../../../packages/schema/src/repository-path-schema";
import { loadCatalog, locale } from "../../../apps/web/src/i18n";
import { useKnowledgeActions } from "../../../apps/web/src/composables/useKnowledge";
import { useKnowledgeCandidates } from "../../../apps/web/src/composables/useKnowledgeCandidates";
import { useKnowledgeStore } from "../../../apps/web/src/stores/knowledge";
import { useProjectsStore } from "../../../apps/web/src/stores/projects";
import { useSessionDecisionsStore } from "../../../apps/web/src/stores/session-decisions";
import { createStoreHarness } from "../helpers/store-harness";

const showToast = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast }) }));

const project = { id: "p-1", name: "Orchard", rootPath: "/orchard" } as ProjectRecord;
const record = (appliesTo: string[]) =>
  ({
    id: "k-1",
    projectId: "p-1",
    kind: "gotcha",
    title: "Port",
    body: "Use port 1",
    tags: [],
    references: [],
    appliesTo,
    status: "active",
  }) as unknown as KnowledgeRecord;

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(async () => {
  await loadCatalog("en-US");
  locale.value = "en-US";
  harness = createStoreHarness();
  showToast.mockReset();
  vi.spyOn(useProjectsStore(), "projects", "get").mockReturnValue([project as ProjectListRecord]);
});
afterEach(async () => {
  locale.value = "zh-TW";
  await harness.cleanup();
});

/** Each editor that takes `appliesTo`: what it sent, and what it said in place of sending. */
const editors = {
  "of a Knowledge": async (typed: string) => {
    const write = vi
      .spyOn(useKnowledgeStore(), "updateKnowledge")
      .mockResolvedValue({ outcome: "knowledge_updated", knowledge: record([]) } as never);
    const actions = useKnowledgeActions();
    actions.openKnowledgeEditor(record(["src/old.ts"]));
    actions.knowledgeEditorForm.value.appliesTo = typed;
    await actions.saveKnowledge();
    return { sent: write.mock.calls[0]?.[0].appliesTo, said: actions.knowledgeEditorError.value };
  },
  "of a decision made Knowledge": async (typed: string) => {
    const write = vi
      .spyOn(useSessionDecisionsStore(), "reviewDecision")
      .mockResolvedValue({ outcome: "session_decision_reviewed", duplicate: false } as never);
    const actions = useKnowledgeActions();
    actions.openAgentDecisionEditor({ id: "d-1", text: "Use port 2", reviewStatus: "pending" } as never, project);
    Object.assign(actions.knowledgeEditorForm.value, { title: "Port", appliesTo: typed });
    await actions.saveKnowledge();
    const said = actions.knowledgeEditorError.value;
    const sent = write.mock.calls[0]?.[0] as { knowledge?: { appliesTo: string[] } } | undefined;
    return { sent: sent?.knowledge?.appliesTo, said };
  },
  "of a candidate": async (typed: string) => {
    const write = vi
      .spyOn(useKnowledgeStore(), "decideKnowledgeCandidate")
      .mockResolvedValue({ outcome: "knowledge_candidate_decided" } as never);
    const editor = useKnowledgeCandidates();
    editor.openCandidateEditor(record([]) as unknown as KnowledgeCandidate);
    editor.candidateForm.value.appliesTo = typed;
    await editor.saveCandidateEditor();
    return { sent: write.mock.calls[0]?.[0].edits?.appliesTo, said: editor.candidateError.value };
  },
};

describe.each(Object.entries(editors))("the editor %s", (_name, save) => {
  it.each(["../a", "a/../b", "/a", "a\\..\\b", "a\0b"])("refuses %j in the words of the server", async (path) => {
    expect(await save(`src/ok.ts\n${path}`)).toEqual({ sent: undefined, said: outsideProjectMessage(path) });
  });

  it("sends the paths it sent before", async () => {
    const typed = " src/** \n~tmp/a.ts\n!src/gen/**\n\na..b/c.ts";
    expect(await save(typed)).toEqual({ sent: ["src/**", "~tmp/a.ts", "!src/gen/**", "a..b/c.ts"], said: "" });
  });
});

it("edits the other fields of a Knowledge that holds such a path since an import", async () => {
  const write = vi
    .spyOn(useKnowledgeStore(), "updateKnowledge")
    .mockResolvedValue({ outcome: "knowledge_updated", knowledge: record([]) } as never);
  const actions = useKnowledgeActions();
  actions.openKnowledgeEditor(record(["/etc/a"]));
  actions.knowledgeEditorForm.value.title = "Port 2";
  await actions.saveKnowledge();
  expect(write.mock.calls[0]![0]).toMatchObject({ title: "Port 2" });
  expect(write.mock.calls[0]![0]).not.toHaveProperty("appliesTo");
});

it("says so of a candidate accepted as it is, before asking the store", async () => {
  const write = vi.spyOn(useKnowledgeStore(), "decideKnowledgeCandidate");
  const candidate = record(["src/a.ts", "/etc/a"]) as unknown as KnowledgeCandidate;
  expect(await useKnowledgeCandidates().acceptCandidate(candidate)).toBe(false);
  expect(showToast.mock.calls).toEqual([[outsideProjectMessage("/etc/a"), "danger"]]);
  expect(write).not.toHaveBeenCalled();
});
