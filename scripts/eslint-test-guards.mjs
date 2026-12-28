// Spellings in a test that pass on Linux and fail on Windows or macOS, refused as `no-restricted-syntax` entries.
// tests/scripts/test-guards-lint.test.ts holds a refused and an accepted example of each.

/** A string, or the written part of a template, whose text matches `pattern`. */
const text = (pattern, message) =>
  [`Literal[value=/${pattern}/i]`, `TemplateElement[value.raw=/${pattern}/i]`].map((selector) => ({
    selector,
    message,
  }));

const TEMPORARY = "/^(TMPDIR|TEMP|TMP)$/";
const TEMPORARY_MESSAGE =
  "Use temporaryDirectoryEnvironment (tests/helpers/temporary-environment.ts): Windows reads TEMP, not TMPDIR.";

const PROJECT_ROWS =
  "Write projects through tests/helpers/project-rows.ts: the product stores canonicalizeProjectRoot(root), so a root written raw is found on Linux only.";

/** Off in tests/helpers/project-rows.ts alone, which holds these statements. */
export const projectRowGuards = [
  ...text("\\bINSERT\\s+(OR\\s+\\w+\\s+)?INTO\\s+projects\\b", PROJECT_ROWS),
  ...text("\\bSET\\b((?!\\bWHERE\\b)[^;])*?\\broot_path\\s*=(?!=)", PROJECT_ROWS),
  {
    // A row object handed to a generic insert: insert("projects", { root_path }).
    selector:
      "CallExpression:has(> Literal[value='projects']) Property[key.name='root_path']:not([value.callee.name='canonicalizeProjectRoot'])",
    message: PROJECT_ROWS,
  },
];

export const portabilityGuards = [
  // A literal value is data handed to a function under test, not a folder a child is moved to.
  ...[
    `ObjectExpression > Property[key.name=${TEMPORARY}]:not([value.type='Literal'])`,
    `AssignmentExpression > MemberExpression.left[property.name=${TEMPORARY}]`,
    `CallExpression[callee.property.name='stubEnv'][arguments.0.value=${TEMPORARY}]`,
  ].map((selector) => ({ selector, message: TEMPORARY_MESSAGE })),
  {
    // The JavaScript one keeps a Windows 8.3 short name (RUNNER~1), so a folder under it has two names.
    selector: "CallExpression[callee.name='realpathSync']",
    message: "Use realpathSync.native: only it gives a Windows folder its long name, as the product sees it.",
  },
];
