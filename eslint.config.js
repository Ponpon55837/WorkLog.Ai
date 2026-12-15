import eslint from "@eslint/js";
import tseslint from "typescript-eslint";
import vue from "eslint-plugin-vue";
import vueParser from "vue-eslint-parser";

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

// A main-module check that compares two spellings of a path is false behind a symlink (/var on macOS): the entry point
// then does nothing and exits 0. Use `isMainModule(import.meta)` (scripts/main-module.mjs) in an unbundled script and
// `isEntry(import.meta.url, stem)` (packages/shared/src/entry-module.ts) in a bundled entry.
const entryComparisonMessage =
  "Do not compare argv[1] with import.meta.url: it is false behind a symlink. Use isMainModule(import.meta) or isEntry(import.meta.url, stem).";
const entryComparison = [
  {
    selector:
      "BinaryExpression[operator=/^[!=]==?$/]:has(MemberExpression[object.type='MetaProperty'][property.name='url'])",
    message: entryComparisonMessage,
  },
  {
    selector:
      "BinaryExpression[operator=/^[!=]==?$/]:has(MemberExpression[computed=true][object.property.name='argv'][property.value=1])",
    message: entryComparisonMessage,
  },
];

export default [
  {
    ignores: [
      "**/dist/**",
      "**/node_modules/**",
      "**/data/**",
      "**/test-results/**",
      "**/test-results-packaged/**",
      "**/playwright-report*/**",
      "**/coverage/**",
      "pnpm-lock.yaml",
    ],
  },
  eslint.configs.recommended,
  {
    files: ["**/*.{js,mjs,ts}"],
    // Each of these compares real paths itself, and cannot use the helpers: they run on any Node (import.meta.main
    // needs 24.2, and a throw would hide their own version message) or ship alone in a plugin.
    ignores: [
      "packages/shared/src/entry-module.ts",
      "scripts/bootstrap.mjs",
      "scripts/dashboard.mjs",
      "scripts/plugin-link.mjs",
      "apps/mcp/src/launcher.ts",
      "plugins/work-intelligence/scripts/launch.mjs",
    ],
    rules: { "no-restricted-syntax": ["error", ...entryComparison] },
  },
  {
    files: ["**/*.{ts,tsx}"],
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
    // Storage canonicalizes a project root (lowercase on Windows, resolved temp paths on macOS), so a test that
    // compares rootPath with the path it passed in passes on Linux and fails elsewhere. Use ids or names instead.
    files: ["tests/**/*.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...entryComparison,
        {
          selector: "BinaryExpression[operator=/^[!=]==?$/] > MemberExpression[property.name='rootPath']",
          message:
            "Do not compare rootPath with a raw path: storage canonicalizes roots per OS. Look projects up by id or name.",
        },
      ],
    },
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
      "packages/storage/src/session-repository.ts",
    ],
    rules: {
      "no-restricted-syntax": [
        "error",
        ...entryComparison,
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
