import { createInterface } from "node:readline/promises";
import { AGENT_SETUP_CLI_TEXT } from "./agent-setup-text.js";
import { defaultAgentSetupDependencies, runAgentSetupCli } from "./agent-setup.js";

async function main(): Promise<void> {
  const readline = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY);
    const dependencies = defaultAgentSetupDependencies(
      (message) => console.log(message),
      interactive ? async (question) => (await readline.question(question)).trim().toLowerCase() === "yes" : undefined,
    );
    if (!interactive) console.log(AGENT_SETUP_CLI_TEXT.nonInteractive[dependencies.language]({}));
    process.exitCode = await runAgentSetupCli(process.argv.slice(2), dependencies);
  } finally {
    readline.close();
  }
}

void main();
