import { PiniaColada, useQueryCache } from "@pinia/colada";
import { createPinia, setActivePinia } from "pinia";
import { afterEach, expect, it, vi } from "vitest";
import { createRenderer, h, nextTick, ref } from "vue";

const modules = import.meta.glob("../../../apps/web/src/stores/**/*.ts", { eager: true });

/** Both name a page version, which never changes, and never the same one: they only meet while no version is chosen. */
const NO_VERSION_CHOSEN = JSON.stringify(["knowledge", "page-version", "", ""]);

/** Nodes nobody looks at: only the lifecycle of the component matters here. */
const { createApp } = createRenderer<object, object>({
  insert: () => undefined,
  remove: () => undefined,
  patchProp: () => undefined,
  createElement: () => ({}),
  createText: () => ({}),
  createComment: () => ({}),
  setText: () => undefined,
  setElementText: () => undefined,
  parentNode: () => null,
  nextSibling: () => null,
});

afterEach(() => vi.unstubAllGlobals());

// 0 observers: the store took `useQuery` from Colada, not from useStoreQuery. 2: one key is defined in two places.
it("observes every query exactly once after the component that created its store is gone", async () => {
  vi.stubGlobal("fetch", () => new Promise(() => undefined));
  const pinia = createPinia();
  const uses = Object.values(modules).flatMap((module) =>
    Object.values(module as Record<string, unknown>).filter(
      (value): value is () => unknown => typeof value === "function" && "$id" in value,
    ),
  );
  const open = ref(true);
  const Page = { setup: () => (uses.forEach((use) => use()), () => h("i")) };
  const app = createApp({ render: () => (open.value ? h(Page) : null) });
  app.use(pinia).use(PiniaColada);
  setActivePinia(pinia);
  app.mount({});
  open.value = false;
  await nextTick();

  const cache = app.runWithContext(() => useQueryCache());
  const observers = cache.getEntries().map((entry) => [entry.keyHash, entry.deps.size] as const);
  expect(observers.length).toBeGreaterThan(uses.length);
  expect(observers.filter(([, count]) => count !== 1).map(([key, count]) => `${count} × ${key}`)).toEqual([
    `2 × ${NO_VERSION_CHOSEN}`,
  ]);
});
