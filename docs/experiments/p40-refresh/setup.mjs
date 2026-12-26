// 腳本跑的產品：基準提交加 request-rows.patch（知識頁更新請求的列，p40-request-rows 的產品改動移到這個基準），建在儲存庫
// 外面。先在這個儲存庫（或 WI_PRODUCT_ROOT）跑過 `pnpm install --frozen-lockfile` 與 `pnpm build`；相依與沒改到的套件從那裡取。
// 每份 patch 建一次（約 15 秒），放在系統暫存資料夾；WHOLE_PRODUCT 直接指定建好的一份。
import { isMainModule } from "../../../scripts/main-module.mjs";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdtempSync, readdirSync, readFileSync, renameSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
export const BASE_COMMIT = "cc89b54963ca9b7dbfde7ec50200a6e54b77fdeb";
const PATCH = join(HERE, "request-rows.patch");

function build(target) {
  const built = resolve(process.env.WI_PRODUCT_ROOT ?? join(HERE, "../../.."));
  if (!existsSync(join(built, "packages/storage/dist/index.js"))) throw new Error("Run `pnpm build` first.");
  const root = mkdtempSync(`${target}-building-`);
  const parts = ["packages", "apps", "scripts", "plugins", "package.json", "tsconfig.base.json"];
  execFileSync("tar", ["x"], {
    cwd: root,
    input: execFileSync("git", ["archive", BASE_COMMIT, ...parts], {
      cwd: resolve(HERE, "../../.."),
      maxBuffer: 1 << 30,
    }),
  });
  execFileSync("git", ["apply", "--whitespace=nowarn", PATCH], { cwd: root });
  symlinkSync(join(built, "node_modules"), join(root, "node_modules"));
  for (const name of ["packages", "apps"].flatMap((group) =>
    readdirSync(join(root, group)).map((each) => join(group, each)),
  ))
    for (const made of ["node_modules", "dist"])
      if (existsSync(join(built, name, made)))
        cpSync(join(built, name, made), join(root, name, made), { recursive: true, verbatimSymlinks: true });
  for (const name of ["packages/core", "packages/schema", "packages/storage"])
    execFileSync(process.execPath, [join(built, "node_modules/typescript/bin/tsc"), "-p", name], {
      cwd: root,
      stdio: "inherit",
    });
  if (!existsSync(target)) renameSync(root, target);
}
export async function patchedProduct() {
  if (process.env.WHOLE_PRODUCT) return process.env.WHOLE_PRODUCT;
  const target = join(
    tmpdir(),
    `wi-p40-whole-${createHash("sha256").update(BASE_COMMIT).update(readFileSync(PATCH)).digest("hex").slice(0, 12)}`,
  );
  if (!existsSync(target)) build(target);
  return target;
}
if (isMainModule(import.meta)) console.log(await patchedProduct());
