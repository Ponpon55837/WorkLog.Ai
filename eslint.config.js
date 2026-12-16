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

// Whether a script was started, or only imported, is answered in exactly two places. `isMainModule(import.meta)`
// (scripts/main-module.mjs, i.e. `import.meta.main`) in a script nobody bundles; and no question at all in a bundled or
// packaged entry, which is a thin file that calls its process function unconditionally. A comparison of path strings
// (argv[1] against import.meta.url) is false behind a symlink (/var on macOS): the script then does nothing and exits 0.
// So the script path, `process.argv[1]`, is not read anywhere else, however it is spelled. A place that must read it
// (it runs on any Node, or ships alone) says so on the line: `eslint-disable-next-line no-restricted-syntax -- reason`;
// the one file that cannot carry a comment (apps/mcp/src/launcher.ts) is switched off below.
const entryComparisonMessage =
  "Do not read process.argv[1] (the script path): comparing it with import.meta.url is false behind a symlink. Use isMainModule(import.meta) from scripts/main-module.mjs, or make the file a thin entry that calls its process function unconditionally.";
const entryComparison = [
  // process.argv[1] and process["argv"][1]
  "MemberExpression[computed=true][property.value=1][object.object.name='process']:matches([object.property.name='argv'], [object.property.value='argv'])",
  // process.argv.at(1), .slice(1), .with(1, ...)
  "CallExpression[callee.property.name=/^(at|slice|splice|with|toSpliced)$/][arguments.0.value=1][callee.object.object.name='process'][callee.object.property.name='argv']",
  // const [, script] = process.argv; const args = process.argv; script = process.argv; [...process.argv]
  "VariableDeclarator[init.object.name='process'][init.property.name='argv']",
  "AssignmentExpression[right.object.name='process'][right.property.name='argv']",
  "SpreadElement[argument.object.name='process'][argument.property.name='argv']",
  // const { argv } = process; import { argv } from "node:process"
  "VariableDeclarator[init.name='process'] > ObjectPattern > Property[key.name='argv']",
  "ImportDeclaration[source.value=/^(node:)?process$/] > ImportSpecifier[imported.name='argv']",
].map((selector) => ({ selector, message: entryComparisonMessage }));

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
    rules: { "no-restricted-syntax": ["error", ...entryComparison] },
  },
  {
    // The launcher's identity is the hash of the file `tsc` emits for it, so one byte, a comment included, makes every
    // supervised MCP ask its Agent to reconnect (tests/mcp/launcher-identity.test.ts). It cannot carry an exemption
    // comment; the exemption is here. It only imports node: modules so it starts on any Node: no helper, no core file.
    files: ["apps/mcp/src/launcher.ts"],
    rules: { "no-restricted-syntax": "off" },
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
