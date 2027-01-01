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

const WAIT_MESSAGE =
  "Wait for the condition, or name the wait (tests/helpers/waits.ts): a number of milliseconds is no proof that another process got there.";
/** The shortest hang bound that the slowest runner stays inside; vi.waitFor gives up with a failure, so it is no delay. */
const SHORTEST_BOUND_MS = 20_000;
const WAITS_FOR = "CallExpression[callee.property.name=/^(waitFor|waitUntil)$/]";
const BOUND_MESSAGE = `A bound below ${SHORTEST_BOUND_MS} ms fails a slow Windows or macOS runner: it only ends a hang.`;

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
  ...[
    "NewExpression[callee.name='Promise'] CallExpression[callee.name='setTimeout'][arguments.0.type='Identifier'][arguments.1.type='Literal']",
    // The same through node:timers/promises, under the names it is imported as.
    "CallExpression[callee.name=/^(delay|sleep|wait|setTimeout)$/][arguments.0.type='Literal']",
  ].map((selector) => ({ selector, message: WAIT_MESSAGE })),
  ...[
    `${WAITS_FOR} > Literal.arguments[value<${SHORTEST_BOUND_MS}]`,
    `${WAITS_FOR} > ObjectExpression > Property[key.name='timeout'] > Literal[value<${SHORTEST_BOUND_MS}]`,
    `CallExpression[callee.property.name='poll'] > ObjectExpression > Property[key.name='timeout'] > Literal[value<${SHORTEST_BOUND_MS}]`,
  ].map((selector) => ({ selector, message: BOUND_MESSAGE })),
  {
    // The JavaScript one keeps a Windows 8.3 short name (RUNNER~1), so a folder under it has two names.
    selector: "CallExpression[callee.name='realpathSync']",
    message: "Use realpathSync.native: only it gives a Windows folder its long name, as the product sees it.",
  },
];

/** Off in tests/helpers/temporary-directory.ts alone, which makes the folder. */
export const temporaryDirectoryGuards = ["callee.name", "callee.property.name"].map((name) => ({
  selector: `CallExpression[${name}=/^mkdtemp(Sync)?$/]`,
  message:
    "Use makeTemporaryDirectory (tests/helpers/temporary-directory.ts): the temporary directory of macOS is behind a link, so a path that a child process, a stack frame or import.meta.url reports never equals the one mkdtempSync returned.",
}));

/** For the tests Vitest runs: Playwright's `expect.poll` takes the limit of playwright.config.ts instead. */
export const unboundedWaitGuards = [
  "MemberExpression[object.name='vi'][property.name=/^(waitFor|waitUntil)$/]",
  "MemberExpression[object.name='expect'][property.name='poll']",
].map((selector) => ({
  selector,
  message:
    "Use eventually (tests/helpers/eventually.ts): by itself this gives up after 1 s, which a loaded runner outlasts.",
}));
