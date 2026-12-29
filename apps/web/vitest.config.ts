import { fileURLToPath } from "node:url";
import vue from "@vitejs/plugin-vue";
import { defineConfig } from "vitest/config";
import { isolatedEnvironmentSetup } from "../../tests/helpers/isolated-environment-setup.ts";
import { ciTestReport } from "../../tests/helpers/ci-test-report.ts";

export const webAliases = {
  "@pinia/colada": fileURLToPath(new URL("./node_modules/@pinia/colada/dist/index.mjs", import.meta.url)),
  pinia: fileURLToPath(new URL("./node_modules/pinia/dist/pinia.js", import.meta.url)),
  vue: fileURLToPath(new URL("./node_modules/vue", import.meta.url)),
  "vue-router": fileURLToPath(new URL("./node_modules/vue-router", import.meta.url)),
  // `tests/helpers/json-shape-values.ts` reads the shapes of the imported columns.
  zod: fileURLToPath(new URL("../../packages/schema/node_modules/zod", import.meta.url)),
};

export default defineConfig({
  plugins: [vue()],
  resolve: { alias: webAliases },
  test: {
    ...ciTestReport(),
    setupFiles: [isolatedEnvironmentSetup],
    // Compiles .vue files with their client render function so components can be mounted in a test renderer, with no DOM.
    environment: "./tests/web/helpers/client-render-environment.ts",
    include: ["tests/web/**/*.test.ts"],
  },
});
