import { fileURLToPath } from "node:url";

/** The two halves of the database template, for a suite's `setupFiles` and `globalSetup` (database-template.ts). */
export const databaseTemplateSetup = fileURLToPath(new URL("./database-template.ts", import.meta.url));
export const databaseTemplateGlobalSetup = fileURLToPath(new URL("./database-template-build.ts", import.meta.url));
