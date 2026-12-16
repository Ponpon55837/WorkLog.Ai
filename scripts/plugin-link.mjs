#!/usr/bin/env node
import console from "node:console";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { isMainModule } from "./main-module.mjs";
import { linkFilePath } from "../plugins/work-intelligence/scripts/desktop-integration.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

export function linkRepository({ root = repositoryRoot, remove = false, environment = process.env, home } = {}) {
  const path = home === undefined ? linkFilePath(environment) : linkFilePath(environment, home);
  if (remove) {
    if (!existsSync(path)) return { path, message: "No plugin link to remove." };
    rmSync(path);
    return { path, message: `Removed the plugin link ${path}.` };
  }
  const missing = existsSync(join(root, "apps/mcp/dist/index.js")) ? "" : " Run pnpm build before using the plugin.";
  let previous;
  try {
    previous = JSON.parse(readFileSync(path, "utf8")).repositoryRoot;
  } catch {
    previous = undefined;
  }
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  writeFileSync(path, `${JSON.stringify({ repositoryRoot: root }, null, 2)}\n`, { mode: 0o600 });
  const replaced = previous && previous !== root ? ` (replaced ${previous})` : "";
  return { path, message: `Linked the Work Intelligence plugin to ${root}${replaced}.${missing}` };
}

if (isMainModule(import.meta)) {
  const { path, message } = linkRepository({ remove: process.argv.includes("--remove") });
  console.log(message);
  console.log(`Link file: ${path}`);
}
