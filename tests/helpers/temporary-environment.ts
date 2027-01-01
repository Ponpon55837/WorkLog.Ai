/** The environment that moves a child's temporary directory: Windows reads TEMP then TMP, the others TMPDIR. */
export function temporaryDirectoryEnvironment(directory: string): Record<string, string> {
  return Object.fromEntries(["TMPDIR", "TEMP", "TMP"].map((name) => [name, directory]));
}
