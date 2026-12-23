// Builds the web app into a temporary folder with one repair of "enabled query without an observer" applied.
//   head        the sources as they are
//   store       (A) each query is observed by the store that holds it, so as long as the app runs
//   component   (B) each component that calls a store function observes that store's queries until it is unmounted
//   refetch-all (C) the refresh asks again for every enabled query, observed or not
// The repairs replace what the sources import, so no product file changes and none is copied.
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const WEB = resolve("apps/web");

/** `defineQuery` registers the scope it is called in. In a setup store that is the store's own scope, which never ends. */
const STORE = `
import { defineQuery, useQuery as read } from "@pinia/colada";
export * from "@pinia/colada";
export const useQuery = (options) => defineQuery(() => read(options))();
`;

/**
 * The call inside the store only creates the query, in a scope that ends once a component is registered (a
 * store used without one, as unit tests do, keeps it). Every component that calls the
 * store function is registered, also with the stores that store uses.
 */
const COMPONENT_QUERY = `
import { defineQuery, useQuery as read } from "@pinia/colada";
import { creating } from "exit-flaky:stores";
export * from "@pinia/colada";
export const useQuery = (options) => {
  const observe = defineQuery(() => read(options));
  const store = creating.at(-1);
  if (!store) throw new Error("a query outside a store");
  store.observe.push(observe);
  return store.first.run(observe);
};
`;
const COMPONENT_STORE = `
import { defineStore as define } from "pinia";
import { effectScope, getCurrentInstance } from "vue";
import { creating } from "exit-flaky:stores";
export * from "pinia";
export const defineStore = (id, setup) => {
  const observe = [];
  let first;
  const useStore = define(id, () => {
    first = creating[0]?.first ?? effectScope(true);
    creating.push({ observe, first });
    try {
      return setup();
    } finally {
      creating.pop();
    }
  });
  const observeAll = () => observe.forEach((each) => each());
  const use = (pinia) => {
    const store = useStore(pinia);
    const parent = creating.at(-1);
    if (parent) parent.observe.push(observeAll);
    else if (getCurrentInstance()) {
      observeAll();
      first?.stop();
    }
    return store;
  };
  use.$id = id;
  return use;
};
`;

const REPLACED = {
  head: {},
  store: { "@pinia/colada": STORE },
  component: { "@pinia/colada": COMPONENT_QUERY, pinia: COMPONENT_STORE },
  "refetch-all": {},
};
export const VARIANTS = Object.keys(REPLACED);

export function repair(variant) {
  const modules = REPLACED[variant];
  const applied = new Set();
  return {
    name: "exit-flaky-repair",
    enforce: "pre",
    resolveId(source, importer) {
      if (source === "exit-flaky:stores") return "\0exit-flaky:stores";
      if (importer?.startsWith("\0exit-flaky:") && !source.startsWith(".")) {
        return this.resolve(source, join(WEB, "src/main.ts"), { skipSelf: true });
      }
      if (modules[source] && importer?.startsWith(join(WEB, "src"))) {
        applied.add(source);
        return `\0exit-flaky:${source}`;
      }
      return undefined;
    },
    load(id) {
      if (id === "\0exit-flaky:stores") return "export const creating = [];";
      return id.startsWith("\0exit-flaky:") ? modules[id.slice("\0exit-flaky:".length)] : undefined;
    },
    transform(code, id) {
      if (variant !== "refetch-all" || !id.endsWith("/composables/useAppRefresh.ts")) return undefined;
      const changed = code.replace(".invalidateQueries()", '.invalidateQueries({}, "all")');
      if (changed !== code) applied.add("refresh");
      return changed;
    },
    buildEnd() {
      const wanted = variant === "refetch-all" ? 1 : Object.keys(modules).length;
      if (applied.size !== wanted) this.error(`the ${variant} repair no longer fits the sources`);
    },
  };
}

/** Returns the folder to start the server in: it serves `apps/web/dist` below the folder it runs in. */
export async function build(variant, temp) {
  const root = join(temp, variant);
  const outDir = join(root, "apps/web/dist");
  mkdirSync(outDir, { recursive: true });
  const vite = await import(createRequire(join(WEB, "package.json")).resolve("vite"));
  const { default: vue } = await import(createRequire(join(WEB, "package.json")).resolve("@vitejs/plugin-vue"));
  await vite.build({
    root: WEB,
    configFile: false,
    logLevel: "error",
    plugins: [repair(variant), vue()],
    build: { outDir, emptyOutDir: true },
  });
  return root;
}
