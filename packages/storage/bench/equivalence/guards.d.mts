export interface LiveLocations {
  files: string[];
  directories: string[];
}
export function liveLocations(options: {
  env: Record<string, string | undefined>;
  home: string;
  repositoryRoot: string;
}): LiveLocations;
export function assertRealCopyAllowed(path: string, locations: LiveLocations): string;
export function schemaVersionOf(copyPath: string): number;
export function assertSchemaSupported(copyPath: string, baseSchemaVersion: number): number;
