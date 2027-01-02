// The spellings the lint refuses (most of them in a test, from scripts/eslint-test-guards.mjs), each with the one to write instead. A lint is a help,
// not a proof: a statement assembled from parts, or a column named by a variable, is not seen.
import { fileURLToPath } from "node:url";
import { ESLint } from "eslint";
import { describe, expect, it } from "vitest";

const repositoryRoot = fileURLToPath(new URL("../..", import.meta.url));
const eslint = new ESLint({ cwd: repositoryRoot });
const RULES = ["no-restricted-syntax", "no-restricted-imports", "@typescript-eslint/no-restricted-imports"];

async function hits(code: string, filePath = "tests/storage/synthetic.test.ts"): Promise<number> {
  const [result] = await eslint.lintText(code, { filePath: `${repositoryRoot}/${filePath}` });
  const messages = result?.messages ?? [];
  expect(messages.filter((message) => message.fatal)).toEqual([]);
  return messages.filter((message) => RULES.includes(message.ruleId ?? "")).length;
}

/** For each rule: what is refused, and what is accepted in its place. */
const EXAMPLES: Record<string, { file?: string; refused: string[]; accepted: string[] }> = {
  "projects.root_path is written through the helper": {
    refused: [
      `db.prepare("UPDATE projects SET root_path = ? WHERE id = ?").run(root, id);`,
      `db.exec("INSERT INTO projects (id, root_path) VALUES ('p', '/p')");`,
      `db.exec(\`insert or replace into projects (id) values ('\${id}')\`);`,
      `db.exec(\`UPDATE projects SET name = 'a', root_path = '/moved' WHERE id = 'p'\`);`,
      `db.exec("UPDATE projects SET root_path = root_path || '-moved'");`,
      `insert("projects", { id, root_path: \`/p/\${id}\` });`,
    ],
    accepted: [
      `insertProject(db, { id, root_path: root });`,
      `setProjectRoot(db, root, { id });`,
      `db.prepare("UPDATE projects SET name = ? WHERE root_path = ?").run(name, root);`,
      `db.prepare("SELECT root_path FROM projects WHERE root_path = ?").get(root);`,
      `insert("projects", { id, root_path: canonicalizeProjectRoot(\`/p/\${id}\`) });`,
    ],
  },
  "a folder is resolved by the file system": {
    refused: [`const real = realpathSync(root);`],
    accepted: [`const real = realpathSync.native(root);`],
  },
  "a temporary folder is made by its real path": {
    refused: [
      // tests/storage/call-sites.test.ts compared a stack frame with this one, and eight tests failed on macOS only.
      `const root = mkdtempSync(join(tmpdir(), "wi-call-sites-"));`,
      `const root = realpathSync.native(mkdtempSync(join(tmpdir(), "a-")));`,
      `const root = fs.mkdtempSync(path.join(os.tmpdir(), "a-"));`,
      `const root = await mkdtemp(join(tmpdir(), "a-"));`,
      `const parent = tmpdir(); const root = mkdtempSync(join(parent, "a-"));`,
    ],
    accepted: [
      `const root = makeTemporaryDirectory("a-");`,
      `const inner = makeTemporaryDirectory("a-", root);`,
      `const missing = join(tmpdir(), "no-such-folder");`,
      `mkdirSync(join(root, "a"));`,
    ],
  },
  "a child's temporary directory is moved in all three variables": {
    refused: [
      `spawn(node, args, { env: { ...process.env, TMPDIR: folder, TMP: folder } });`,
      `const env = { TEMP: folder };`,
      `process.env.TMPDIR = folder;`,
      `vi.stubEnv("TMPDIR", folder);`,
    ],
    accepted: [
      `spawn(node, args, { env: { ...process.env, ...temporaryDirectoryEnvironment(folder) } });`,
      `const input = { TMPDIR: "/synthetic/tmp" };`,
      `const { TMPDIR } = process.env;`,
    ],
  },
  "a wait is named": {
    refused: [
      `await new Promise((resolve) => setTimeout(resolve, 200));`,
      `await new Promise<void>((wake) => setTimeout(wake, 0));`,
      `await delay(50);`,
    ],
    accepted: [
      `await betweenPolls(5);`,
      `await letPass(200, "nothing reports it");`,
      `await new Promise((resolve) => setTimeout(resolve, LOCK_HOLD_MS));`,
      `const timer = setTimeout(() => reject(new Error("no answer")), 5_000);`,
    ],
  },
  "a bound on a wait only ends a hang": {
    file: "tests/e2e/synthetic.spec.ts",
    refused: [
      `await row.waitFor({ timeout: 5_000 });`,
      `await row.waitFor({ state: "detached", timeout: 5_000 });`,
      `await expect.poll(read, { timeout: 10_000 }).toBe(true);`,
    ],
    accepted: [
      `await row.waitFor({ timeout: 20_000 });`,
      `await row.waitFor();`,
      `await expect.poll(read).toBe(true);`,
    ],
  },
  "a wait for a condition has the time of its test": {
    refused: [
      `await vi.waitFor(check);`,
      `await vi.waitFor(check, 4_000);`,
      `await vi.waitFor(check, { interval: 1 });`,
      `await vi.waitUntil(() => done);`,
      `await expect.poll(read).toBe(true);`,
    ],
    accepted: [
      `await eventually(check);`,
      `await eventually(check, { interval: 1 });`,
      `await child.waitFor("ready");`,
    ],
  },
  "a text of the interface is read when it is shown": {
    file: "apps/web/src/composables/synthetic.ts",
    refused: [
      `const copy = { title: t("session.restoreThisSession") };`,
      `export const LABELS: Record<string, string> = { created: t("graph.knowledgeCreated") };`,
      `const options = list.concat([t("common.week")]);`,
    ],
    accepted: [
      `const copy = translatedRecord({ title: "session.restoreThisSession" });`,
      `const title = () => t("session.restoreThisSession");`,
      `function ask() { return confirmAction({ title: t("session.restoreThisSession") }); }`,
      `const unit = { get title() { return t("reports.byDay"); } };`,
      `const useLabels = () => ({ nested: [format(t("common.week"))] });`,
    ],
  },
  "a text of the shell, which another language does not build again": {
    file: "apps/web/src/components/layout/Synthetic.vue",
    refused: [`<script setup lang="ts">\nconst keys = { step: t("manage.keyStepKeys") };\n</script>`],
    accepted: [
      `<script setup lang="ts">\nconst keys = computed(() => t("manage.keyStepKeys"));\n</script>`,
      `<template>\n  <p>{{ t("manage.keyStepKeys") }}</p>\n</template>`,
    ],
  },
};

describe.each(Object.entries(EXAMPLES))("%s", (_rule, { file, refused, accepted }) => {
  it.each(refused)("refuses %s", async (code) => {
    expect(await hits(code, file)).toBeGreaterThan(0);
  });

  it.each(accepted)("accepts %s", async (code) => {
    expect(await hits(code, file)).toBe(0);
  });
});

describe("a helper that holds what the others may not write", () => {
  it.each([
    ["tests/helpers/project-rows.ts", `db.exec("UPDATE projects SET root_path = '/a'");`],
    ["tests/helpers/temporary-directory.ts", `const made = mkdtempSync(join(parent, prefix));`],
    ["tests/helpers/eventually.ts", `await vi.waitFor(check, { timeout, interval });`],
  ])("%s is the one file that may", async (helper, write) => {
    expect(await hits(write, helper)).toBe(0);
    expect(await hits(write, "tests/helpers/other.ts")).toBeGreaterThan(0);
  });
});
