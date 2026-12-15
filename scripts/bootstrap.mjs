// `pnpm bootstrap`. A thin entry with no check of its own: it runs on any Node and reports a version that is too old
// (a check like `import.meta.main` would throw first on Node before 24.2).
import process from "node:process";
import { runBootstrap } from "./bootstrap-core.mjs";

process.exitCode = await runBootstrap(process.argv.slice(2));
