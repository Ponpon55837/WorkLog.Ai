import { posix, win32 } from "node:path";

export type BackupNameKind =
  "automatic" | "manual" | "migration" | "deletion" | "session_deletion" | "maintenance" | "restore" | "import";

export interface ParsedBackupName {
  readonly kind: BackupNameKind;
  readonly createdAt: string;
  readonly sequence: number;
}

function pathApi(platform: NodeJS.Platform): typeof posix {
  return platform === "win32" ? win32 : posix;
}

export function backupPrefix(databasePath: string, platform: NodeJS.Platform = process.platform): string {
  const { basename, extname } = pathApi(platform);
  return `${basename(databasePath, extname(databasePath))}-`;
}

/** What the start of a backup's name says it was made for; the upgrade's also carries the schema version it left. */
const NAME_PREFIXES: ReadonlyArray<readonly [RegExp, BackupNameKind]> = [
  [/^automatic-/, "automatic"],
  [/^manual-/, "manual"],
  [/^pre-migration-v(\d+)-/, "migration"],
  [/^pre-maintenance-/, "maintenance"],
  [/^pre-restore-/, "restore"],
  [/^pre-delete-/, "deletion"],
  [/^pre-session-delete-/, "session_deletion"],
  [/^pre-import-/, "import"],
];

/** The time a backup was made and its place among those of the same second, from the end of its name. */
function parseStamp(stamp: string): Omit<ParsedBackupName, "kind"> | null {
  const match = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z(?:-(\d+))?$/.exec(stamp);
  if (!match) {
    return null;
  }
  const createdAt = `${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}Z`;
  const date = new Date(createdAt);
  const sequence = Number(match[7] ?? 1);
  if (
    Number.isNaN(date.valueOf()) ||
    date.toISOString().replace(/\.000Z$/, "Z") !== createdAt ||
    !Number.isSafeInteger(sequence) ||
    (match[7] !== undefined && sequence < 2)
  ) {
    return null;
  }
  return { createdAt, sequence };
}

/**
 * A name with no kind prefix at all is the legacy form (stamp only), kept as a manual backup. Any prefix that is not in
 * the table is left on the stamp, which then does not parse, so an unknown kind is refused rather than treated as manual.
 */
export function parseBackupName(value: string): ParsedBackupName | null {
  for (const [prefix, kind] of NAME_PREFIXES) {
    const match = prefix.exec(value);
    if (!match) continue;
    const version = Number(match[1] ?? 1);
    const parsed = Number.isSafeInteger(version) && version >= 1 ? parseStamp(value.slice(match[0].length)) : null;
    return parsed && { kind, ...parsed };
  }
  const legacy = parseStamp(value);
  return legacy && { kind: "manual", ...legacy };
}

export function isSafeDatabaseBackupFileName(databasePath: string, fileName: string): boolean {
  return parseDatabaseBackupFileName(databasePath, fileName) !== null;
}

export function parseDatabaseBackupFileName(
  databasePath: string,
  fileName: string,
  platform: NodeJS.Platform = process.platform,
): ParsedBackupName | null {
  const containsControlCharacter = Array.from(fileName).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint < 0x20 || codePoint === 0x7f;
  });
  if (
    fileName.length > 255 ||
    fileName.includes("..") ||
    /[\\/%:*?"<>|]/.test(fileName) ||
    containsControlCharacter ||
    pathApi(platform).basename(fileName) !== fileName
  ) {
    return null;
  }
  const prefix = backupPrefix(databasePath, platform);
  if (!fileName.startsWith(prefix) || !fileName.endsWith(".sqlite")) {
    return null;
  }
  return parseBackupName(fileName.slice(prefix.length, -".sqlite".length));
}
