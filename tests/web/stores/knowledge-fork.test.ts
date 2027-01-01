import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { useKnowledgeForkStore } from "../../../apps/web/src/stores/knowledge-fork.js";
import { useProjectsStore } from "../../../apps/web/src/stores/projects.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { createStoreHarness, jsonResponse, type StoreRequest } from "../helpers/store-harness.js";
import { eventually } from "../../helpers/eventually.js";

const FORK = "/api/knowledge/old/fork";
const KEEP = `${FORK}/keep`;
const target = () => ({ projectId: "p1", knowledgeId: "old" });
const words = (id: string, body = `${id} body`) => ({
  kind: "gotcha",
  title: id,
  body,
  tags: [],
  references: [],
  appliesTo: [],
  status: "active",
});
const rule = (id: string, body?: string) => ({ id, projectId: "p1", ...words(id, body) });

let harness: ReturnType<typeof createStoreHarness>;
/** The rules the server holds now, and how many of them one answer carries in full. */
let held: ReturnType<typeof rule>[];
let inFull: number;
let keep: (request: StoreRequest) => unknown;
let single: (id: string) => unknown;

async function open() {
  await useProjectsStore().loadProjects();
  const store = useKnowledgeForkStore();
  store.show(target());
  await eventually(() => expect(store.answer ?? store.error).toBeTruthy());
  return store;
}
const shown = (store: ReturnType<typeof useKnowledgeForkStore>) => store.fork?.rules.map(({ id }) => id);
const sent = () => harness.calls.filter(({ url }) => url.pathname === KEEP).map(({ body }) => body);

beforeEach(() => {
  held = [rule("a"), rule("b")];
  inFull = 20;
  keep = () => ({ outcome: "knowledge_fork_kept", knowledgeId: "old", ruleIds: [], duplicate: false });
  single = (id) => ({ outcome: "knowledge_history", knowledge: held.find((item) => item.id === id) });
  harness = createStoreHarness((request) => {
    const path = request.url.pathname;
    if (path === "/api/projects") return [{ id: "p1", name: "Orchard", rootPath: "/work/orchard", status: "tracked" }];
    if (path === KEEP) return keep(request);
    if (path === FORK)
      return {
        outcome: "knowledge_fork",
        replaced: { ...rule("old"), status: "archived" },
        open: true,
        branches: [],
        ruleIds: held.map(({ id }) => id),
        rules: held.slice(0, inFull),
        ...(held.length > inFull ? { rulesTruncated: true } : {}),
      };
    return single(path.split("/")[3]!);
  });
});

afterEach(async () => {
  await harness.cleanup();
});

describe("the rules that replaced one item", () => {
  it("are all read, those the answer only names included", async () => {
    held = Array.from({ length: 23 }, (_, index) => rule(`r${index}`));
    const store = await open();
    expect(shown(store)).toEqual(held.map(({ id }) => id));
    expect(store.fork?.rules.at(-1)?.body).toBe("r22 body");
  });

  it("are not shown as a list that lacks one: the read says it failed", async () => {
    held = Array.from({ length: 22 }, (_, index) => rule(`r${index}`));
    const answer = single;
    single = (id) => (id === "r21" ? { outcome: "not_found", knowledgeId: id } : answer(id));
    const store = await open();
    expect(store.fork).toBeUndefined();
    expect(store.error).toBe(t("knowledge.fork.reread"));
  });
});

describe("keeping them all", () => {
  it("names every rule on screen, with the words shown of it", async () => {
    held = [rule("a"), rule("b"), rule("c")];
    const store = await open();
    expect(await store.keepAll()).toBe("go");
    const ruleIds = ["a", "b", "c"];
    expect(sent()).toEqual([
      { projectRoot: "/work/orchard", ruleIds, seenRules: ruleIds.map((id) => ({ id, ...words(id) })) },
    ]);
  });

  it("is never sent again by itself when the rules had changed: they are read again and it says so", async () => {
    const store = await open();
    keep = () => {
      held = [rule("a"), rule("b2")];
      return jsonResponse({ error: "changed", code: "knowledge_fork_changed", details: { ruleIds: ["a", "b2"] } }, 409);
    };
    expect(await store.keepAll()).toBe("changed");
    expect(sent()).toHaveLength(1);
    expect(shown(store)).toEqual(["a", "b2"]);
    expect(store.changed).toBe(true);
    expect(store.keepError).toBe("");
  });

  it("says why it failed otherwise, and leaves the rules on screen", async () => {
    const store = await open();
    keep = () => jsonResponse({ error: "Fictional outage.", code: "service_unavailable" }, 503);
    expect(await store.keepAll()).toBe("failed");
    expect(store.keepError).not.toBe("");
    expect(store.changed).toBe(false);
    expect(shown(store)).toEqual(["a", "b"]);
  });
});

describe("archiving one of them", () => {
  it("goes on only while the rules still read as shown", async () => {
    const store = await open();
    expect(await store.stillAsShown()).toBe("go");
    for (const now of [[rule("a")], [rule("a"), rule("b", "Rewritten.")]]) {
      held = now;
      expect(await store.stillAsShown()).toBe("changed");
      expect(store.changed).toBe(true);
      expect(store.fork?.rules).toEqual(now);
    }
  });
});

it("the screen that leaves does not take the one that replaced it along", async () => {
  const store = await open();
  const next = target();
  store.show(next);
  store.leave(target());
  expect(shown(store)).toEqual(["a", "b"]);
  store.leave(next);
  expect(store.fork).toBeUndefined();
});
