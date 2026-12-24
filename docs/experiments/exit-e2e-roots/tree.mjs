// A copy of the tests beside links to everything they import, so a case can change the tests, the server or the served app
// without touching the repository.
import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, readdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { buildVariant } from "./variants.mjs";

const FOLDER = resolve("docs/experiments/exit-e2e-roots");

function replaceOnce(file, from, to) {
  const text = readFileSync(file, "utf8");
  if (text.split(from).length !== 2) throw new Error(`${file} no longer holds one: ${from}`);
  writeFileSync(
    file,
    text.replace(from, () => to),
  );
}

/** GET requests matching `path` wait `ms[n % ms.length]` before the real handler answers (`second`: only one that
 * comes while another is being answered; `fresh`: the browser keeps no copy, so every page load waits): the pressure of a busy machine, repeatable. */
const DELAYS = `const rules = JSON.parse(process.env.EXIT_ROOTS_DELAYS ?? "[]").map((rule) => ({ ...rule, seen: 0 }));
const server = createServer((request, response) => {
  const rule = rules.find((one) => request.method === "GET" && new RegExp(one.path).test(request.url));
  const alone = rule?.second && !rule.busy;
  if (alone) {
    rule.busy = true;
    response.once("close", () => (rule.busy = false));
  }
  const wait = rule && !alone ? rule.ms[rule.seen++ % rule.ms.length] : 0;
  if (rule?.fresh) {
    const { writeHead } = response;
    response.writeHead = (status, headers) =>
      writeHead.call(response, status, { ...headers, "Cache-Control": "no-store" });
  }
  if (wait) setTimeout(() => handler(request, response), wait);
  else handler(request, response);
});`;

/** `loop`: a test of the serial suite to run `rounds` times on one set of fixtures, each round on its own. */
export async function makeTree(root, { variant, patched, loop, rounds }) {
  mkdirSync(join(root, "apps"), { recursive: true });
  for (const name of ["packages", "node_modules", "scripts", "package.json", "tsconfig.base.json", "tsconfig.e2e.json"])
    symlinkSync(resolve(name), join(root, name));
  for (const name of readdirSync("apps").filter((name) => !variant || name !== "web"))
    symlinkSync(resolve("apps", name), join(root, "apps", name));
  if (variant) {
    mkdirSync(join(root, "apps/web"));
    for (const name of readdirSync("apps/web").filter((name) => name !== "dist"))
      symlinkSync(resolve("apps/web", name), join(root, "apps/web", name));
    await buildVariant(variant, join(root, "apps/web/dist"));
  }
  cpSync("tests", join(root, "tests"), { recursive: true });
  const tests = join(root, "tests/e2e");
  if (patched) execFileSync("git", ["apply", "--unsafe-paths", join(FOLDER, "tests.patch")], { cwd: root });
  for (const file of readdirSync(FOLDER).filter((name) => name.endsWith(".spec.mjs")))
    cpSync(join(FOLDER, file), join(tests, file));
  replaceOnce(join(tests, "server.mjs"), "const server = createServer(handler);", DELAYS);
  if (loop) {
    const file = join(tests, "work-intelligence.spec.ts");
    replaceOnce(file, 'mode: "serial", retries: 0', "retries: 0");
    // After a red round Playwright starts a new worker, which seeds the fixtures once more: the item is there twice then.
    const seen = 'await expect(page.getByTestId("outstanding-items-loading")).toBeVisible();';
    const [before, after] = readFileSync(file, "utf8").split(seen);
    writeFileSync(
      file,
      `${before}${seen}${after.replace(" }),\n    ).toBeVisible", " }).first(),\n    ).toBeVisible")}`,
    );
    replaceOnce(
      file,
      `  test("${loop}", `,
      `  for (const round of Array(${rounds}).keys()) test(\`${loop} #\${round}\`, `,
    );
  }
}
