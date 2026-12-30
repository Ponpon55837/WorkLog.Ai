import { PiniaColada } from "@pinia/colada";
import { getActivePinia } from "pinia";
import { createRenderer, h } from "vue";
import type { Router } from "vue-router";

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

/** Runs a composable as the setup of a mounted component, with the active Pinia; `unmount` ends its lifetime. */
export function mountComposable<T>(run: () => T, router?: Router): { result: T; unmount: () => void } {
  let result!: T;
  const app = createApp({
    setup: () => {
      result = run();
      return () => h("div");
    },
  });
  app.use(getActivePinia()!).use(PiniaColada);
  if (router) app.use(router);
  app.mount({});
  return { result, unmount: () => app.unmount() };
}
