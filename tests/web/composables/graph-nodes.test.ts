import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GraphNode } from "@work-intelligence/core";
import { useGraph } from "../../../apps/web/src/composables/useGraph.js";
import { useGraphStore } from "../../../apps/web/src/stores/graph.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { statusLabels } from "../../../apps/web/src/utils/labels.js";
import { verificationVisual } from "../../../apps/web/src/utils/status.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const push = vi.hoisted(() => vi.fn());
vi.mock("../../../apps/web/src/router", () => ({ router: { push } }));

let harness: ReturnType<typeof createStoreHarness>;
beforeEach(() => {
  harness = createStoreHarness();
  push.mockReset();
});
afterEach(async () => harness.cleanup());

const node = (kind: string, metadata: Record<string, unknown> = {}, label = "label"): GraphNode =>
  ({ id: `${kind}:1`, kind, label, metadata }) as GraphNode;

describe("useGraph node text", () => {
  it("names a file by its name and describes it by its folder, on either separator", () => {
    const { graphNodeDisplayLabel, graphNodeDescription } = useGraph();
    expect(graphNodeDisplayLabel(node("file", {}, "src\\db\\pool.ts"))).toBe("pool.ts");
    expect(graphNodeDescription(node("file", {}, "src/db/pool.ts"))).toBe("src/db");
    expect(graphNodeDescription(node("file", {}, "pool.ts"))).toBe(t("graph.projectRoot"));
    expect(graphNodeDisplayLabel(node("session", {}, "a/b"))).toBe("a/b");
  });

  it("reads a Session without a verification as not supplied, never as not run", () => {
    const { graphNodeDescription } = useGraph();
    expect(graphNodeDescription(node("session"))).toBe(
      t("graph.files", { label: verificationVisual("not_supplied").label, value: "0" }),
    );
    expect(graphNodeDescription(node("session", { verification: "passed", changedFilesCount: 3 }))).toBe(
      t("graph.files", { label: verificationVisual("passed").label, value: "3" }),
    );
  });

  it("describes Knowledge and evidence by their kind and a project by its status", () => {
    const { graphNodeDescription } = useGraph();
    expect(graphNodeDescription(node("knowledge", { kind: "gotcha" }))).toBe("gotcha");
    expect(graphNodeDescription(node("evidence"))).toBe("evidence");
    expect(graphNodeDescription(node("project", { status: "paused" }))).toBe(statusLabels.paused);
    expect(graphNodeDescription(node("project", { status: "elsewhere" }))).toBe("elsewhere");
  });

  it("names a node's project, and says so when it has none or an unlisted one", async () => {
    harness.setResponder(() => ({
      outcome: "graph",
      projects: [{ id: "p-1", name: "Orchard" }],
      nodes: [],
      edges: [],
      pageInfo: {},
      hasMore: false,
    }));
    await useGraphStore().loadGraph();
    const { graphNodeProjectName } = useGraph();
    await eventually(() => expect(useGraphStore().graph).not.toBeNull());
    expect(graphNodeProjectName({ ...node("file"), projectId: "p-1" })).toBe("Orchard");
    expect(graphNodeProjectName({ ...node("file"), projectId: "p-2" })).toBe(t("common.trackedProjects"));
    expect(graphNodeProjectName(node("file"))).toBe("—");
  });

  it("closes the finder when it opens a Session or the projects page", () => {
    const store = useGraphStore();
    const open = vi.spyOn(useSessionsStore(), "openSessionDetail").mockResolvedValue("shown");
    const actions = useGraph();
    store.pathFinderOpen = true;
    store.selectGraphNode(node("session"));
    actions.openGraphSession({ ...node("session"), sessionId: "s-1" });
    expect([store.pathFinderOpen, store.selectedGraphNode]).toEqual([false, null]);
    expect(open).toHaveBeenCalledWith("s-1", { failureMessage: t("graph.couldNotLoadTheSession") });
    store.pathFinderOpen = true;
    actions.openGraphProject();
    expect(store.pathFinderOpen).toBe(false);
    expect(push).toHaveBeenCalledWith({ name: "projects" });
  });
});
