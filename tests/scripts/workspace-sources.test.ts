import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build, stop } from "esbuild";
import { afterAll, describe, expect, it } from "vitest";
import { workspaceSources } from "../../scripts/bundle.mjs";

// esbuild keeps a process running for the next build.
afterAll(() => stop());

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

/** Every export of a workspace package built into its `dist`, with the source that target is built from. */
function builtExports(): Array<{ specifier: string; source: string }> {
  return readdirSync(join(repositoryRoot, "packages")).flatMap((name) => {
    const manifest = join(repositoryRoot, "packages", name, "package.json");
    const { exports = {} } = JSON.parse(readFileSync(manifest, "utf8")) as {
      exports?: Record<string, string | { import?: string }>;
    };
    return Object.entries(exports).flatMap(([subpath, target]) =>
      typeof target === "object" && target.import?.startsWith("./dist/")
        ? [
            {
              specifier: `@work-intelligence/${name}${subpath.slice(1)}`,
              source: `packages/${name}/${target.import.replace("./dist/", "src/").replace(/\.js$/, ".ts")}`,
            },
          ]
        : [],
    );
  });
}

/** Bundles one module that imports `specifiers`, resolved as the standalone bundle resolves them. */
function bundle(specifiers: string[]): Promise<{ metafile: { inputs: Record<string, unknown> } }> {
  return build({
    stdin: {
      contents: specifiers.map((specifier) => `import ${JSON.stringify(specifier)};`).join("\n"),
      resolveDir: repositoryRoot,
    },
    absWorkingDir: repositoryRoot,
    bundle: true,
    platform: "node",
    format: "esm",
    write: false,
    metafile: true,
    logLevel: "silent",
    plugins: [workspaceSources],
  });
}

describe("the bundle reads workspace packages from their sources", () => {
  it("resolves every built export to the source it is built from, so a clean checkout bundles before any build", async () => {
    const exported = builtExports();
    expect(exported.length).toBeGreaterThan(0);
    expect(exported.filter(({ source }) => !existsSync(join(repositoryRoot, source)))).toEqual([]);
    const inputs = Object.keys((await bundle(exported.map(({ specifier }) => specifier))).metafile.inputs);
    expect(inputs).toEqual(expect.arrayContaining(exported.map(({ source }) => source)));
    expect(inputs.filter((input) => /^packages\/[^/]+\/dist\//.test(input))).toEqual([]);
  });

  it("fails an import with no source instead of taking what `dist` happens to hold", async () => {
    await expect(bundle(["@work-intelligence/shared/no-such-module"])).rejects.toThrow("has no TypeScript source");
  });
});
