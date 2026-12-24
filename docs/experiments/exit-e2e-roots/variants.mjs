// Builds the web app into a temporary folder with one change to its sources; no product file is touched.
//   head              the sources as they are
//   autofocus-marker  repair: the attribute that names the first control is `data-autofocus`, which no browser acts on
//   saved-version     repair: a save puts the Session its answer holds into the cache before the editor closes
//   saved-stale       wrong repair: the same place, but it keeps the revision that was there before the save
//   no-skeleton       product fault: the list of open items never shows that it is loading
//   checklist-stuck   product fault: the first-run checklist stays although a project and a Session exist
//   refresh-dead      product fault: the refresh button of the System status page does nothing
import { mkdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";

const WEB = resolve("apps/web");
const DETAIL =
  "const invalidations = [\n        queryCache.invalidateQueries({ key: [...queryKeys.sessions.detail, input.sessionId], exact: true }),";
const patchDetail = (session) => `const detailKey = [...queryKeys.sessions.detail, input.sessionId];
      const shown = queryCache.getQueryData(detailKey) as SessionDetail | undefined;
      if (shown) queryCache.setQueryData(detailKey, { ...shown, session: ${session} });
      ${DETAIL}`;

/** Every edit: a file, the text it must hold exactly `times` times, and what replaces it. */
const EDITS = {
  head: [],
  "autofocus-marker": [
    {
      file: "components/ui/UiTextarea.vue",
      from: ':autofocus="autofocus"',
      to: ':data-autofocus="autofocus || undefined"',
    },
    {
      file: "components/ui/UiTextInput.vue",
      from: ':autofocus="autofocus"',
      to: ':data-autofocus="autofocus || undefined"',
    },
    { file: "components/ui/UiConfirmHost.vue", from: "<UiButton autofocus", to: "<UiButton data-autofocus" },
    { file: "composables/useFocusTrap.ts", from: '"[autofocus]"', to: '"[data-autofocus]"' },
  ],
  "saved-version": [
    {
      file: "stores/sessions.ts",
      from: "onSuccess: async (_result, input) => {\n      " + DETAIL,
      to: "onSuccess: async (result, input) => {\n      " + patchDetail("result.session"),
    },
  ],
  "saved-stale": [
    {
      file: "stores/sessions.ts",
      from: "onSuccess: async (_result, input) => {\n      " + DETAIL,
      to:
        "onSuccess: async (result, input) => {\n      " +
        patchDetail("{ ...result.session, writeRevision: shown.session.writeRevision }"),
    },
  ],
  "no-skeleton": [
    { file: "components/domain/OutstandingItemsBox.vue", from: 'v-if="loading && !loaded"', to: 'v-if="false"' },
  ],
  "checklist-stuck": [
    {
      file: "views/DashboardView.vue",
      from: "dashboard.value.finalizedSessions === 0)",
      to: "dashboard.value.finalizedSessions >= 0)",
    },
  ],
  "refresh-dead": [
    {
      file: "views/SystemStatusView.vue",
      from: ':disabled="loading" @click="refreshSystemStatus"',
      to: ':disabled="loading"',
    },
  ],
};
export const VARIANTS = Object.keys(EDITS);

/** Writes the built app to `outDir`. */
export async function buildVariant(variant, outDir) {
  const edits = EDITS[variant];
  if (!edits) throw new Error(`unknown variant ${variant}`);
  mkdirSync(outDir, { recursive: true });
  const applied = new Set();
  const edit = {
    name: "exit-roots-variant",
    enforce: "pre",
    transform(code, id) {
      const mine = edits.filter(({ file }) => id === join(WEB, "src", file));
      if (mine.length === 0) return undefined;
      return mine.reduce((text, one) => {
        if (text.split(one.from).length !== 2) this.error(`${variant} no longer fits ${one.file}`);
        applied.add(one);
        return text.replace(one.from, () => one.to);
      }, code);
    },
    buildEnd(error) {
      if (!error && applied.size !== edits.length) this.error(`${variant} no longer fits the sources`);
    },
  };
  const from = createRequire(join(WEB, "package.json"));
  const vite = await import(from.resolve("vite"));
  const { default: vue } = await import(from.resolve("@vitejs/plugin-vue"));
  await vite.build({
    root: WEB,
    configFile: false,
    logLevel: "error",
    plugins: [edit, vue()],
    build: { outDir, emptyOutDir: true },
  });
}
