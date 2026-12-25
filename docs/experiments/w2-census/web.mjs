// The Web's own source of WI_PRODUCT_ROOT, rendered on the server: what a person reads in the Session panel.
import { createRequire } from "node:module";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { ROOT } from "./lib.mjs";

const web = createRequire(join(ROOT, "apps/web/package.json"));
const load = async (name) => import(pathToFileURL(web.resolve(name)).href);
const { createServer } = await load("vite");
const vue = (await load("@vitejs/plugin-vue")).default;

export async function openWeb() {
  const server = await createServer({
    root: join(ROOT, "apps/web"),
    configFile: false,
    logLevel: "error",
    appType: "custom",
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, hmr: false, watch: null, ws: false },
    plugins: [vue()],
  });
  const module = (path) => server.ssrLoadModule(`/src/${path}`);
  const { createSSRApp, h } = await load("vue");
  const { renderToString } = await load("vue/server-renderer");
  const { loadCatalog, locale, t } = await module("i18n/index.ts");
  await loadCatalog(locale.value);
  const summary = (await module("components/domain/SessionPanelSummary.vue")).default;
  return {
    t,
    markdown: (await module("utils/session-markdown.ts")).sessionMarkdown,
    panel: (props) => renderToString(createSSRApp({ render: () => h(summary, props) })),
    close: () => server.close(),
  };
}
