import { existsSync } from "node:fs";
import { error, warn } from "node:console";
import { dirname, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import process from "node:process";
import { gateScriptEntry } from "../plugins/work-intelligence/scripts/node-range.mjs";
import { processLanguage } from "../plugins/work-intelligence/scripts/display-language.mjs";

const TEXT = {
  "zh-TW": {
    notBuilt: "找不到正式版檔案，請先在專案根目錄執行 pnpm build。",
    details: "詳細結果請執行 pnpm check",
  },
  "en-US": {
    notBuilt: "The production files were not found; run pnpm build in the project root first.",
    details: "Run pnpm check for the details.",
  },
};

const repositoryDirectory = dirname(fileURLToPath(import.meta.url));
// Before anything is read or opened: this is the entry of `pnpm start` and of the login service.
gateScriptEntry(import.meta.url);
const webDirectory = resolve(repositoryDirectory, "../apps/web/dist");
const serverEntry = resolve(repositoryDirectory, "../apps/server/dist/index.js");
const language = processLanguage();

if (!existsSync(resolve(webDirectory, "index.html")) || !existsSync(serverEntry)) {
  error(TEXT[language].notBuilt);
  process.exitCode = 1;
} else {
  process.env.WORK_INTELLIGENCE_WEB_DIST = webDirectory;
  try {
    // Quiet unless a local Agent skill or hook is out of date; never blocks or fails startup.
    const { collectStartupHints } = await import(
      pathToFileURL(resolve(repositoryDirectory, "../apps/server/dist/startup-check.js")).href
    );
    const hints = collectStartupHints({ language });
    if (hints.length > 0) {
      for (const hint of hints) warn(hint);
      warn(TEXT[language].details);
    }
  } catch {
    // The check is advisory.
  }
  await import(pathToFileURL(serverEntry).href);
}
