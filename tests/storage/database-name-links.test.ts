import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, relative, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { restoreDatabase } from "../../packages/storage/src/backup.js";
import { databaseName, holdDatabaseName, type DatabaseName } from "../../packages/storage/src/database-open.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/*
 * T(p) = p is a link ? T(resolve(realpath(dirname p), readlink p)) : resolve(p)   (#666 M-C)
 *
 * The one configuration the old text form got wrong: a linked folder that holds a relative link with `..`. The operating
 * system takes `..` from the real folder; text takes it from the link's name. Everywhere else the two forms name the
 * same lock file, so a program with the old form and this one still exclude each other.
 * Making symbolic links needs a right on Windows, so these cases run on Linux and macOS.
 */
const directories: string[] = [];

afterEach(() => {
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function sandbox(): string {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-name-")));
  directories.push(directory);
  return directory;
}

/** The form before #666, `..` taken by text. */
function textName(path: string): DatabaseName {
  let name = resolve(path);
  for (;;) {
    try {
      if (!lstatSync(name).isSymbolicLink()) return name as DatabaseName;
      name = resolve(dirname(name), readlinkSync(name));
    } catch {
      return name as DatabaseName;
    }
  }
}

function databaseHolding(path: string, project: string): string {
  const store = new WorkIntelligenceStore(path);
  store.addProject(project, `/synthetic/${project.toLowerCase()}`);
  store.close();
  return path;
}

function backupHolding(directory: string, project: string): string {
  const store = new WorkIntelligenceStore(join(directory, `${project}-live.sqlite`));
  const backup = join(directory, `${project}.sqlite`);
  try {
    store.addProject(project, `/synthetic/${project.toLowerCase()}`);
    store.exportTo(backup);
  } finally {
    store.close();
  }
  return backup;
}

/** What the App reads when it opens `path`. */
function projectsAt(path: string): string[] {
  const store = new WorkIntelligenceStore(path);
  try {
    return store.listProjects().map((project) => project.name);
  } finally {
    store.close();
  }
}

/**
 * `shortcut -> deep/folder`, and in that folder `work.sqlite -> ../data.sqlite`: opening `shortcut/work.sqlite` opens
 * `deep/data.sqlite`; the text form says `data.sqlite` beside `shortcut`.
 */
function linkedFolderWithParentLink() {
  const root = sandbox();
  mkdirSync(join(root, "deep", "folder"), { recursive: true });
  symlinkSync(join(root, "deep", "folder"), join(root, "shortcut"));
  symlinkSync(join("..", "data.sqlite"), join(root, "deep", "folder", "work.sqlite"));
  return {
    root,
    path: join(root, "shortcut", "work.sqlite"),
    opened: join(root, "deep", "data.sqlite"),
    textual: join(root, "data.sqlite"),
    backups: join(root, "backups"),
  };
}

describe.skipIf(process.platform === "win32")("the name a path through links stands for", () => {
  it("a linked folder with a `../` link in it: the restore goes to the file the App opens", () => {
    const { root, path, opened, textual, backups } = linkedFolderWithParentLink();
    expect(textName(path)).toBe(textual);
    expect(databaseName(path)).toBe(opened);
    databaseHolding(path, "Before");
    expect(existsSync(opened)).toBe(true);
    restoreDatabase({
      source: backupHolding(root, "Restored"),
      databasePath: path,
      upgradeAllowedAt: databaseName(path),
      backup: { directory: backups },
      initializeStaging: () => undefined,
    });
    expect(projectsAt(path)).toEqual(["Restored"]);
    expect(existsSync(textual)).toBe(false);
    expect(existsSync(`${textual}.name-lock`)).toBe(false);
  });

  it("the same place, with a connection of a program that has the text form still open: refused in use, nothing changed", () => {
    const { root, path, opened, textual, backups } = linkedFolderWithParentLink();
    databaseHolding(path, "Live");
    const source = backupHolding(root, "Restored");
    // Such a program shares the lock of the other name, which this restore never looks at, and keeps its connection.
    const held = holdDatabaseName(textual as DatabaseName, 0, () => {
      const old = new DatabaseSync(path);
      try {
        expect(old.prepare("SELECT name FROM projects").all()).toEqual([{ name: "Live" }]);
        const before = readFileSync(opened);
        const names = () => readdirSync(dirname(opened)).filter((name) => !name.endsWith(".name-lock"));
        const beforeNames = names();
        let code: unknown;
        try {
          restoreDatabase({
            source,
            databasePath: path,
            upgradeAllowedAt: databaseName(path),
            backup: { directory: backups },
            initializeStaging: () => undefined,
          });
        } catch (error) {
          code = (error as { code?: unknown }).code;
        }
        expect(code).toBe("RESTORE_DATABASE_IN_USE");
        expect(readFileSync(opened).equals(before)).toBe(true);
        expect(names()).toEqual(beforeNames);
      } finally {
        old.close();
      }
      return true;
    });
    expect(held).toEqual({ done: true });
    expect(projectsAt(path)).toEqual(["Live"]);
  });

  /** Each place builds one path; the text form and T must lock the same file. */
  const places: Record<string, (root: string) => string> = {
    "an ordinary path": (root) => databaseHolding(join(root, "real", "work.sqlite"), "One"),
    "a file that does not exist": (root) => join(root, "real", "none.sqlite"),
    "a folder that does not exist": (root) => join(root, "nowhere", "none.sqlite"),
    "a linked folder": (root) => {
      databaseHolding(join(root, "real", "work.sqlite"), "One");
      symlinkSync(join(root, "real"), join(root, "shortcut"));
      return join(root, "shortcut", "work.sqlite");
    },
    "an absolute link": (root) => {
      databaseHolding(join(root, "real", "work.sqlite"), "One");
      symlinkSync(join(root, "real", "work.sqlite"), join(root, "alias.sqlite"));
      return join(root, "alias.sqlite");
    },
    "a relative link without `..`, in a linked folder": (root) => {
      databaseHolding(join(root, "real", "work.sqlite"), "One");
      symlinkSync("work.sqlite", join(root, "real", "alias.sqlite"));
      symlinkSync(join(root, "real"), join(root, "shortcut"));
      return join(root, "shortcut", "alias.sqlite");
    },
    "a link to nothing": (root) => {
      symlinkSync(join("real", "later.sqlite"), join(root, "alias.sqlite"));
      return join(root, "alias.sqlite");
    },
  };

  it.each(Object.keys(places))("%s: the lock file is the one the text form locks", (name) => {
    const root = sandbox();
    mkdirSync(join(root, "real"));
    const path = places[name]!(root);
    const now = databaseName(path);
    const before = textName(path);
    expect(basename(now)).toBe(basename(before));
    if (!existsSync(dirname(now))) {
      expect(now).toBe(before);
      return;
    }
    const taken = holdDatabaseName(now, 0, () => holdDatabaseName(before, 0, () => "both"));
    expect(taken).toEqual({ done: undefined });
    expect(statSync(`${now}.name-lock`).ino).toBe(statSync(`${before}.name-lock`).ino);
  });

  it("a path whose last component is not a link is returned as it is written, linked folder and all", () => {
    const root = sandbox();
    mkdirSync(join(root, "real"));
    symlinkSync(join(root, "real"), join(root, "shortcut"));
    const path = join(root, "shortcut", "work.sqlite");
    expect(databaseName(path)).toBe(path);
    expect(databaseName(relative(process.cwd(), path))).toBe(path);
  });
});
