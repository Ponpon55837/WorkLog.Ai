#!/usr/bin/env node
// Builds preview.html: the product's own renderer (as it is, and with app-window.patch) over src/mock.mjs, in one file.
// node build.mjs --current <built checkout> --new <built checkout with the patches>
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const here = dirname(fileURLToPath(import.meta.url));
const { values } = parseArgs({ options: { current: { type: "string" }, new: { type: "string" } } });

async function page(root) {
  const { build } = createRequire(join(root, "apps/desktop/package.json"))("esbuild");
  const renderer = join(root, "apps/desktop/src/renderer/repair");
  const core = join(root, "packages/desktop-core/dist");
  const bundle = async (entry) => {
    const result = await build({
      entryPoints: [entry],
      bundle: true,
      minify: true,
      write: false,
      platform: "browser",
      format: "iife",
      target: "chrome140",
      charset: "utf8",
      logLevel: "warning",
      plugins: [
        {
          name: "preview",
          setup(context) {
            context.onResolve({ filter: /^@core\// }, ({ path }) => ({ path: join(core, `${path.slice(6)}.js`) }));
            // buildRepairState only calls string functions; the modules beside it name Node built-ins at load time.
            context.onResolve({ filter: /^node:/ }, ({ path }) => ({ path, namespace: "stub" }));
            context.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
              contents: "const any = new Proxy(function () {}, { get: (_, key) => (key === '__esModule' ? undefined : any), apply: () => any, construct: () => ({}) }); module.exports = any;",
            }));
          },
        },
      ],
    });
    return result.outputFiles[0].text.replaceAll("</script", "<\\/script");
  };
  const css = [join(root, "packages/ui-tokens/tokens.css"), join(renderer, "repair.css")].map((file) => readFileSync(file, "utf8"));
  const scripts = [
    `<script>window.PREVIEW_OPTIONS = __OPTIONS__;</script>`,
    `<script>${await bundle(join(here, "src/mock.mjs"))}</script>`,
    `<script>${await bundle(join(renderer, "repair.ts"))}</script>`,
  ];
  return readFileSync(join(renderer, "index.html"), "utf8")
    .replace(/<meta\s+http-equiv="Content-Security-Policy"[^>]*>/, "")
    .replace(/\s*<link rel="stylesheet"[^>]*>/g, "")
    .replace(/\s*<script[^>]*src="repair\.js"[^>]*><\/script>/, "")
    .replace("</head>", () => `<style>${css.join("\n")}</style></head>`)
    .replace("</body>", () => `${scripts.join("\n")}</body>`);
}

const pages = JSON.stringify({ new: await page(values.new), current: await page(values.current) }).replaceAll("<", "\\u003c");
const html = readFileSync(join(here, "src/host.html"), "utf8").replace("__PAGES__", () => pages);
writeFileSync(join(here, "preview.html"), html);
process.stdout.write(`preview.html ${Math.round(Buffer.byteLength(html) / 1024)} KB\n`);
