import { RUNTIME_TEXT, type LocalizedText } from "./runtime-text.js";
export type AclCheck = "checked" | "skipped";

export interface PermissionPolicy {
  readonly platform: NodeJS.Platform;
  readonly uid: number | undefined;
}

export interface EntryOwnership {
  readonly mode: number;
  readonly uid: number;
}

const WORLD_WRITABLE = 0o002;

export function currentPermissionPolicy(): PermissionPolicy {
  return { platform: process.platform, uid: process.getuid?.() };
}

export function permissionProblem(entry: EntryOwnership, policy: PermissionPolicy): LocalizedText | undefined {
  if (policy.platform === "win32") return undefined;
  if ((entry.mode & WORLD_WRITABLE) !== 0)
    return (language) => RUNTIME_TEXT.worldWritable[language]((entry.mode & 0o7777).toString(8));
  const { uid } = policy;
  if (uid !== undefined && entry.uid !== uid) {
    return (language) => RUNTIME_TEXT.otherOwner[language](entry.uid, uid);
  }
  return undefined;
}
