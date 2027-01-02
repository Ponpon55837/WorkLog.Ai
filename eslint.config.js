import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import vue from "eslint-plugin-vue";
import vueParser from "vue-eslint-parser";
import scriptPath from "./scripts/eslint-script-path.mjs";
import {
  portabilityGuards,
  projectRowGuards,
  temporaryDirectoryGuards,
  unboundedWaitGuards,
} from "./scripts/eslint-test-guards.mjs";

// Declare before use: a const/let referenced above its declaration throws at runtime (temporal dead zone).
// Function declarations are hoisted, so they may sit below the code that calls them.
const declareBeforeUse = [
  "error",
  { functions: false, classes: true, variables: true, typedefs: false, ignoreTypeReferences: true },
];
const unusedVariables = [
  "error",
  {
    args: "after-used",
    argsIgnorePattern: "^_",
    caughtErrors: "none",
    varsIgnorePattern: "^_",
  },
];

// Only useFocusTrap gives a dialog its first focus. The browser also acts on a native `autofocus`, and WebKit does it
// frames later, taking focus back from where a person moved it (#659). The two fields declare a prop of that name.
const nativeAutofocus = {
  element: "/^(?!(UiTextInput|UiTextarea)$)/",
  message: "Use `data-autofocus`, which useFocusTrap reads: the browser acts on `autofocus` by itself, frames later.",
};

// Whether a script was started, or only imported, is answered in exactly two places. `isMainModule(import.meta)`
// (scripts/main-module.mjs, i.e. `import.meta.main`) in a script nobody bundles; and no question at all in a bundled or
// packaged entry, which is a thin file that calls its process function unconditionally. A comparison of path strings
// (argv[1] against import.meta.url) is false behind a symlink (/var on macOS): the script then does nothing and exits 0.
// So the script path is read nowhere else: `worklog/script-path` (scripts/eslint-script-path.mjs) allows a short list of
// spellings of `process.argv` and refuses the rest. A file that must read argv whole is listed here, in a closed table
// with its reason, and the rule is off for that file alone. There is no inline exemption: tests/scripts/entry-lint.test.ts
// checks that no comment in the repository disables the rule, and that this table is the one the test expects.
export const scriptPathReaders = {
  "apps/mcp/src/launcher.ts":
    "The launcher's identity is the hash of the file `tsc` emits for it, so one byte, a comment included, makes every supervised MCP ask its Agent to reconnect (tests/mcp/launcher-identity.test.ts). It cannot carry an exemption comment, import a helper or hand off to a core file; it only imports node: modules so it starts on any Node.",
  "apps/desktop/src/main/index.ts":
    "Passes the whole argv to the flag parsers (isQuitLaunch, isOpenDashboardLaunch, ...), which only test for flags such as --quit; it never reads the script path.",
  "apps/desktop/src/main/legacy.ts":
    "Passes the whole argv to detectLaunchMode, which only tests for the background flag; it never reads the script path.",
};

// Every extension ESLint lints as JavaScript or TypeScript. The rule below and the scan in tests/scripts/entry-lint.test.ts
// both read this one list, so a file the rule covers is a file the scan covers.
export const lintedExtensions = ["js", "mjs", "cjs", "jsx", "ts", "mts", "cts", "tsx"];
const typescriptExtensions = lintedExtensions.filter((extension) => extension.includes("ts"));

// Storage canonicalizes a project root (lowercase on Windows, resolved temp paths on macOS), so a test that compares
// rootPath with the path it passed in passes on Linux and fails elsewhere. Use ids or names instead.
const rootPathComparison = {
  selector: "BinaryExpression[operator=/^[!=]==?$/] > MemberExpression[property.name='rootPath']",
  message:
    "Do not compare rootPath with a raw path: storage canonicalizes roots per OS. Look projects up by id or name.",
};

// `t()` answers in the language of the moment: outside a function that is the one the App started in.
const textReadOnce = {
  selector: "CallExpression[callee.name='t']:not(:function CallExpression)",
  message: "Read the text where it is shown, or keep the keys in `translatedRecord`: this is read once, at the start.",
};

const testGuards = [projectRowGuards, temporaryDirectoryGuards, unboundedWaitGuards, portabilityGuards];
/** The refused spellings of the tests in `files`, without the groups in `except`; a later entry replaces an earlier one. */
const testSyntax = (files, except) => ({
  files,
  rules: {
    "no-restricted-syntax": [
      "error",
      rootPathComparison,
      ...testGuards.filter((group) => !except.includes(group)).flat(),
    ],
  },
});

export default [
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/data/**",
      "**/test-results/**",
      "**/test-reports/**",
      "**/test-results-packaged/**",
      "**/playwright-report*/**",
      "**/coverage/**",
      "pnpm-lock.yaml",
    ],
  },
  eslint.configs.recommended,
  {
    files: [`**/*.{${lintedExtensions.join(",")}}`],
    plugins: { worklog: scriptPath },
    rules: { "worklog/script-path": "error" },
  },
  {
    files: ["**/*.jsx"],
    languageOptions: { parserOptions: { ecmaFeatures: { jsx: true } } },
  },
  {
    files: Object.keys(scriptPathReaders),
    rules: { "worklog/script-path": "off" },
  },
  {
    files: [`**/*.{${typescriptExtensions.join(",")}}`],
    languageOptions: {
      parser: tseslint.parser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
      },
    },
    plugins: {
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "no-debugger": "error",
      "no-undef": "off",
      "no-unused-vars": "off",
      "@typescript-eslint/no-unused-vars": unusedVariables,
      "@typescript-eslint/no-use-before-define": declareBeforeUse,
    },
  },
  {
    // The call-site scan (packages/storage/bench/call-sites.mjs) knows a database by its type: a query on an `any` is
    // in no list, so nobody is asked what it costs.
    files: ["packages/*/src", "apps/server/src", "apps/mcp/src"].map(
      (source) => `${source}/**/*.{${typescriptExtensions.join(",")}}`,
    ),
    rules: { "@typescript-eslint/no-explicit-any": "error" },
  },
  {
    // A page and an overlay are built again in another language, so their `<script setup>` may read once; the shell is not.
    files: ["apps/web/src/**/*.ts", "apps/web/src/App.vue", "apps/web/src/components/layout/*.vue"],
    rules: { "no-restricted-syntax": ["error", textReadOnce] },
  },
  testSyntax([`tests/**/*.{${lintedExtensions.join(",")}}`], []),
  testSyntax(["tests/e2e/**"], [unboundedWaitGuards]),
  // Each helper that holds what the other tests may not write, and the test of the rules, which quotes the statements.
  testSyntax(["tests/helpers/project-rows.ts", "tests/scripts/test-guards-lint.test.ts"], [projectRowGuards]),
  testSyntax(["tests/helpers/temporary-directory.ts"], [temporaryDirectoryGuards]),
  testSyntax(["tests/helpers/eventually.ts"], [unboundedWaitGuards]),
  {
    files: [`apps/desktop/tests/**/*.{${lintedExtensions.join(",")}}`],
    rules: { "no-restricted-syntax": ["error", ...temporaryDirectoryGuards] },
  },
  {
    // The desktop renderer is bundled for the browser: the desktop-core package root pulls in Node modules, so it
    // may only supply types there. Values come from the browser-safe subpaths (`/shell/i18n`, `/shell/agents-state`, ...).
    files: ["apps/desktop/src/renderer/**/*.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "@work-intelligence/desktop-core",
              allowTypeImports: true,
              message: "Import values from a browser-safe desktop-core subpath; the package root needs Node.",
            },
          ],
        },
      ],
    },
  },
  {
    // Git is started in one file of the storage package (#706 A3 r4, r5): the argv of a Git fact is the witness or
    // pin(W) ++ sub, and a second place that starts one is a second source. Live feedback only; `tests/storage/git-source-boundary.test.ts`
    // holds the sets (processes, `.git` reads, casts) over the whole product.
    files: ["packages/storage/src/**/*.ts"],
    ignores: ["packages/storage/src/git-witness.ts"],
    rules: {
      "@typescript-eslint/no-restricted-imports": [
        "error",
        {
          paths: [
            {
              name: "node:child_process",
              message: "Start Git only in git-witness.ts: the argv of a Git fact is the witness or pin(W) ++ sub.",
            },
            {
              name: "child_process",
              message: "Start Git only in git-witness.ts: the argv of a Git fact is the witness or pin(W) ++ sub.",
            },
          ],
        },
      ],
    },
  },
  {
    // `vi.hoisted` runs before the imports, so this test cannot `import process from "node:process"`; it uses the global.
    files: ["tests/shared/mcp-runtime-finalizer.test.mjs"],
    languageOptions: { globals: { process: "readonly" } },
  },
  {
    // The comparison with the agreed screens: Node scripts, with callbacks Playwright evaluates in the page.
    files: ["tests/e2e/agreed/*.{mjs,js}"],
    languageOptions: {
      globals: {
        process: "readonly",
        URL: "readonly",
        fetch: "readonly",
        document: "readonly",
        window: "readonly",
        getComputedStyle: "readonly",
        innerWidth: "readonly",
        innerHeight: "readonly",
      },
    },
  },
  {
    // Experiment scripts run under Node and use its globals directly.
    files: ["docs/experiments/**/*.mjs"],
    languageOptions: {
      globals: { process: "readonly", console: "readonly" },
    },
    // Some scripts import `process` explicitly; that must not clash with the declared global.
    rules: { "no-redeclare": ["error", { builtinGlobals: false }] },
  },
  {
    files: ["**/*.vue"],
    languageOptions: {
      parser: vueParser,
      parserOptions: {
        ecmaVersion: "latest",
        sourceType: "module",
        parser: tseslint.parser,
      },
    },
    plugins: {
      vue,
      "@typescript-eslint": tseslint.plugin,
    },
    rules: {
      "no-debugger": "error",
      "no-undef": "off",
      "no-unused-vars": "off",
      "vue/no-unused-vars": "error",
      "@typescript-eslint/no-unused-vars": unusedVariables,
      "@typescript-eslint/no-use-before-define": declareBeforeUse,
      // The rest of the <script setup> order is checked by scripts/sfc-layout.mjs (worklog-code-layout skill).
      "vue/define-macros-order": [
        "error",
        { order: ["defineOptions", "defineProps", "defineEmits", "defineModel", "defineSlots"] },
      ],
      "vue/no-restricted-static-attribute": ["error", { key: "autofocus", ...nativeAutofocus }],
      "vue/no-restricted-v-bind": ["error", "/^v-/", { argument: "autofocus", ...nativeAutofocus }],
    },
  },
  {
    // Editor feedback for the query contract. The per-file counts live in tests/storage/query-contract-inventory.test.ts;
    // a file listed in `ignores` has an allowlisted OFFSET with a reason in tests/storage/fixtures/query-contract-allowlist.json.
    files: ["packages/storage/src/**/*.ts"],
    ignores: [
      "packages/storage/src/agent-read-audit-service.ts",
      "packages/storage/src/agent-review-service.ts",
      "packages/storage/src/graph-builder.ts",
      "packages/storage/src/knowledge-repository.ts",
      "packages/storage/src/knowledge-service.ts",
      "packages/storage/src/outstanding-cleanup-service.ts",
      "packages/storage/src/outstanding-item-service.ts",
      "packages/storage/src/query/session-order.ts",
      "packages/storage/src/session-repository.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "TemplateElement[value.raw=/\\bOFFSET\\s+(\\?|\\d|\\$)/i]",
          message:
            "Use the keyset helper in packages/storage/src/query instead of OFFSET, or allowlist the file with a reason.",
        },
        {
          selector: "Literal[value=/\\bOFFSET\\s+(\\?|\\d|\\$)/i]",
          message:
            "Use the keyset helper in packages/storage/src/query instead of OFFSET, or allowlist the file with a reason.",
        },
      ],
    },
  },
];
