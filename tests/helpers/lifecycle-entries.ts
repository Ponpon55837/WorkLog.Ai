// The database commands of the CLI and what each does to what is derived from the facts (#659). "lifecycle": it can
// change facts without the change triggers (restore, redaction, the upgrades it runs), so it has a row in the table of
// `derived-reset.test.ts`. A new command joins here, or `lifecycle-commands.test.ts` is red.
export const DATABASE_COMMANDS: Readonly<Record<string, "lifecycle" | "through-triggers" | "no-facts">> = {
  maintain: "lifecycle",
  "repair-instants": "lifecycle",
  redact: "lifecycle",
  restore: "lifecycle",
  projections: "no-facts",
  backup: "no-facts",
  backups: "no-facts",
  export: "no-facts",
  import: "through-triggers",
};
