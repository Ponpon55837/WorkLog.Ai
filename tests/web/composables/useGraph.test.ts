import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useGraph } from "../../../apps/web/src/composables/useGraph.js";

const routerMocks = vi.hoisted(() => ({ push: vi.fn() }));

vi.mock("../../../apps/web/src/router", () => ({ router: { push: routerMocks.push } }));

let harness: ReturnType<typeof createStoreHarness>;

beforeEach(() => {
  harness = createStoreHarness();
  routerMocks.push.mockClear();
});

afterEach(async () => harness.cleanup());

describe("a Knowledge node of the work graph", () => {
  it("opens that record by its id and project, whatever page the Knowledge list has loaded", () => {
    useGraph().openGraphKnowledge({
      id: "knowledge:rule-1",
      kind: "knowledge",
      label: "Same fictional title",
      projectId: "project-b",
      metadata: {},
    });
    expect(routerMocks.push).toHaveBeenCalledWith({
      name: "knowledge",
      params: { tab: "list" },
      query: { project: "project-b", knowledge: "rule-1" },
    });
  });
});
