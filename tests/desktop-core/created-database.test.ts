import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { missingParentDirectories, removeEmptyDirectories } from "../../packages/desktop-core/src/index.js";

const roots: string[] = [];

function tempRoot(): string {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-created-")));
  roots.push(root);
  return root;
}

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

describe("missingParentDirectories and removeEmptyDirectories", () => {
  it("names only the directories that did not exist, and removes them again while they are empty", () => {
    const root = tempRoot();
    const path = join(root, "made", "deeper", "work.sqlite");
    const created = missingParentDirectories(path);
    expect(created).toEqual([join(root, "made", "deeper"), join(root, "made")]);
    mkdirSync(join(root, "made", "deeper"), { recursive: true });
    removeEmptyDirectories(created);
    expect(existsSync(join(root, "made"))).toBe(false);
    expect(existsSync(root)).toBe(true);
  });

  it("keeps a directory that is not empty and the directories above it", () => {
    const root = tempRoot();
    const created = missingParentDirectories(join(root, "made", "work.sqlite"));
    mkdirSync(join(root, "made"));
    writeFileSync(join(root, "made", "other.txt"), "keep");
    removeEmptyDirectories(created);
    expect(existsSync(join(root, "made", "other.txt"))).toBe(true);
  });
});
