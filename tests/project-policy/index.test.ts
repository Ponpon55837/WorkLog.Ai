import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import type { ProjectRecord } from "../../packages/core/src/index.js";
import {
  canonicalizeProjectRoot,
  createAsyncProjectPathResolver,
  createProjectPathResolver,
  isPathWithinProject,
  matchRegisteredRoots,
  ProjectPolicyGate,
  projectParentPath,
  safeExistingProjectPaths,
  safeProjectPath,
  safeProjectPaths,
} from "../../packages/project-policy/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

function project(status: ProjectRecord["status"]): ProjectRecord {
  return {
    id: "project-1",
    name: "Tracked project",
    rootPath: canonicalizeProjectRoot("C:/work/tracked"),
    status,
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("canonicalizeProjectRoot platform", () => {
  it("case-folds a Windows root into a comparison key only on win32", () => {
    expect(canonicalizeProjectRoot("C:\\Users\\Dev\\Round6-Alpha\\", "win32")).toBe("c:\\users\\dev\\round6-alpha");
    expect(canonicalizeProjectRoot("C:\\", "win32")).toBe("c:\\");
    expect(canonicalizeProjectRoot("/Users/Dev/Round6-Alpha/", "linux")).toBe("/Users/Dev/Round6-Alpha");
    expect(canonicalizeProjectRoot("/Users/Dev/Round6-Alpha", "darwin")).toBe("/Users/Dev/Round6-Alpha");
  });
});

describe("isPathWithinProject", () => {
  const LOCAL = "C:\\work\\orchard";
  const SHARED = "\\\\host\\share\\orchard";
  const PLAIN = "/work/orchard";

  it.each([
    ["win32", LOCAL, ".", true],
    ["win32", LOCAL, "src/a.ts", true],
    ["win32", LOCAL, "..a\\b.ts", true],
    ["win32", LOCAL, "c:/WORK/Orchard/a.ts", true],
    ["win32", LOCAL, "..", false],
    ["win32", LOCAL, "src\\..\\..\\a.ts", false],
    ["win32", LOCAL, "C:\\work\\orchard-2\\a.ts", false],
    ["win32", LOCAL, "\\a.ts", false],
    ["win32", LOCAL, "D:\\work\\orchard\\a.ts", false],
    ["win32", LOCAL, "D:/", false],
    ["win32", LOCAL, "\\\\host\\share\\a.ts", false],
    ["win32", LOCAL, "//host/share/a.ts", false],
    ["win32", LOCAL, "\\\\?\\C:\\work\\orchard\\a.ts", false],
    ["win32", SHARED, "a.ts", true],
    ["win32", SHARED, "//HOST/share/Orchard/a.ts", true],
    ["win32", SHARED, "..\\grove\\a.ts", false],
    ["win32", SHARED, "\\\\host\\other\\orchard\\a.ts", false],
    ["win32", SHARED, "\\\\elsewhere\\share\\orchard\\a.ts", false],
    ["win32", SHARED, "C:\\work\\orchard\\a.ts", false],
    ["linux", PLAIN, "src/a.ts", true],
    ["linux", PLAIN, "..a/b.ts", true],
    ["linux", PLAIN, "/work/orchard/a.ts", true],
    ["linux", PLAIN, "../a.ts", false],
    ["linux", PLAIN, "/work/orchard-2/a.ts", false],
    ["linux", PLAIN, "/Work/orchard/a.ts", false],
    // Paths written on Windows stay refused where they would only be odd names.
    ["linux", PLAIN, "..\\a.ts", false],
    ["linux", PLAIN, "D:\\a.ts", false],
  ] as const)("on %s, with the root %j, answers for %j: %j", (platform, root, path, within) => {
    expect(isPathWithinProject(root, path, platform)).toBe(within);
  });
});

describe("ProjectPolicyGate", () => {
  const grant = { checkoutRoot: null, followWorktrees: false };

  it("denies unknown projects before any project data access", () => {
    const gate = new ProjectPolicyGate({ readProjectByRootPath: () => undefined });
    const decision = gate.check("C:/work/unknown");

    expect(decision.allowed).toBe(false);
    expect(decision.projectStatus).toBe("unregistered");
    expect(decision.reason).toContain("not registered");
  });

  it.each(["unregistered", "paused", "ignored"] as const)("denies %s projects", (status) => {
    const record = project(status);
    const gate = new ProjectPolicyGate({ readProjectByRootPath: () => ({ project: record, grant }) });

    expect(gate.check(record.rootPath)).toMatchObject({ allowed: false, projectStatus: status });
  });

  it("allows only tracked projects and keeps source paths inside the root", () => {
    const record = project("tracked");
    const gate = new ProjectPolicyGate({ readProjectByRootPath: () => ({ project: record, grant }) });

    expect(gate.check(record.rootPath)).toMatchObject({ allowed: true, projectStatus: "tracked" });
    expect(isPathWithinProject(record.rootPath, "handoffs/closing.md")).toBe(true);
    expect(isPathWithinProject(record.rootPath, "../secrets.txt")).toBe(false);
    expect(safeProjectPath(record.rootPath, "handoffs/closing.md")).toContain("handoffs");
    expect(safeProjectPath(record.rootPath, "../secrets.txt")).toBeUndefined();
    expect(isPathWithinProject(record.rootPath, "..\\secrets.txt")).toBe(false);
    expect(isPathWithinProject(record.rootPath, "C:\\outside\\secrets.txt")).toBe(false);
  });

  it("normalizes roots and resolves their parent directory", () => {
    const root = canonicalizeProjectRoot("./work/project///");
    expect(root.endsWith(`${join("work", "project")}`)).toBe(true);
    // A folder's name may end with a space, so it is another folder; a person's input is trimmed where it is read.
    expect(canonicalizeProjectRoot("./work/project ///", "linux")).toBe(
      `${canonicalizeProjectRoot("./work/project", "linux")} `,
    );
    expect(projectParentPath(root)).toBe(dirname(root));
    const filesystemRoot = resolve("/");
    expect(canonicalizeProjectRoot(filesystemRoot)).toBe(filesystemRoot.toLowerCase());
    expect(isPathWithinProject(root, ".")).toBe(true);
    expect(isPathWithinProject(root, "..")).toBe(false);
  });

  it("covers Windows path normalization while restoring the host platform", async () => {
    const platform = Object.getOwnPropertyDescriptor(process, "platform");
    const parent = makeTemporaryDirectory("work-intelligence-policy-platform-");
    const root = join(parent, "MiXeD-Project");
    mkdirSync(root);
    writeFileSync(join(root, "File.ts"), "inside", "utf8");
    try {
      Object.defineProperty(process, "platform", { ...platform, value: "win32" });
      expect(canonicalizeProjectRoot("./MiXeD/Project")).toBe(canonicalizeProjectRoot("./MiXeD/Project").toLowerCase());
      const syncResolver = createProjectPathResolver(root);
      expect(syncResolver.safePath("File.ts")).toBe(syncResolver.safePath("File.ts"));
      const asyncResolver = createAsyncProjectPathResolver(root);
      await expect(asyncResolver.safePath("File.ts")).resolves.toBe(join(root, "File.ts"));
    } finally {
      if (platform) {
        Object.defineProperty(process, "platform", platform);
      }
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("caches synchronous path checks and fails closed for missing existing paths", () => {
    const parent = makeTemporaryDirectory("work-intelligence-policy-sync-");
    const root = join(parent, "project");
    mkdirSync(join(root, "src"), { recursive: true });
    writeFileSync(join(root, "src", "inside.ts"), "inside", "utf8");

    try {
      const resolver = createProjectPathResolver(root);
      const inside = resolver.safePath("src/inside.ts");
      expect(inside).toContain(join("src", "inside.ts"));
      expect(resolver.safePath("src/inside.ts")).toBe(inside);
      expect(resolver.safeExistingPath("src/inside.ts")).toContain(join("src", "inside.ts"));
      expect(resolver.safeExistingPath("src/inside.ts")).toContain(join("src", "inside.ts"));
      expect(resolver.safeExistingPath("src/missing.ts")).toBeUndefined();
      expect(resolver.safePath("../outside.ts")).toBeUndefined();
      expect(resolver.safeExistingPath("src/inside.ts")).toContain(join("src", "inside.ts"));
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("rejects existing symlink paths that resolve outside the project root", () => {
    const parent = makeTemporaryDirectory("work-intelligence-policy-");
    const root = join(parent, "project");
    const outside = join(parent, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "must stay outside", "utf8");

    try {
      symlinkSync(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      rmSync(parent, { recursive: true, force: true });
      return;
    }

    try {
      expect(safeProjectPath(root, "linked/secret.txt")).toBeUndefined();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("resolves a batch asynchronously while preserving order and policy boundaries", async () => {
    const parent = makeTemporaryDirectory("work-intelligence-policy-");
    const root = join(parent, "project");
    const outside = join(parent, "outside");
    mkdirSync(join(root, "src"), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(root, "src", "inside.ts"), "inside", "utf8");
    writeFileSync(join(outside, "secret.txt"), "outside", "utf8");

    try {
      const resolver = createAsyncProjectPathResolver(root);
      const safePaths = await resolver.safePaths(["src/inside.ts", "src/new.ts", "../outside/secret.txt"]);
      expect(safePaths[0]).toContain(`${join("src", "inside.ts")}`);
      expect(safePaths[1]).toContain(`${join("src", "new.ts")}`);
      expect(safePaths[2]).toBeUndefined();
      await expect(resolver.safePaths(["src/inside.ts", "src/inside.ts"])).resolves.toEqual([
        safePaths[0],
        safePaths[0],
      ]);

      const existingPaths = await safeExistingProjectPaths(root, [
        "src/inside.ts",
        "src/new.ts",
        "../outside/secret.txt",
      ]);
      expect(existingPaths[0]).toContain(`${join("src", "inside.ts")}`);
      expect(existingPaths[1]).toBeUndefined();
      expect(existingPaths[2]).toBeUndefined();

      const helperPaths = await safeProjectPaths(root, ["src/inside.ts", "../outside/secret.txt"]);
      expect(helperPaths[0]).toContain(`${join("src", "inside.ts")}`);
      expect(helperPaths[1]).toBeUndefined();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("rejects an asynchronous symlink escape", async () => {
    const parent = makeTemporaryDirectory("work-intelligence-policy-");
    const root = join(parent, "project");
    const outside = join(parent, "outside");
    mkdirSync(root);
    mkdirSync(outside);
    writeFileSync(join(outside, "secret.txt"), "must stay outside", "utf8");

    try {
      symlinkSync(outside, join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
    } catch {
      rmSync(parent, { recursive: true, force: true });
      return;
    }

    try {
      const resolver = createAsyncProjectPathResolver(root);
      await expect(resolver.safeExistingPath("linked/secret.txt")).resolves.toBeUndefined();
      await expect(resolver.safePath("linked/new.txt")).resolves.toBeUndefined();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });

  it("allows lexical paths for an async not-yet-created root but denies existing reads", async () => {
    const parent = makeTemporaryDirectory("work-intelligence-policy-missing-");
    const root = join(parent, "not-created");

    try {
      const resolver = createAsyncProjectPathResolver(root);
      await expect(resolver.safePath("handoffs/new.md")).resolves.toBe(join(root, "handoffs", "new.md"));
      await expect(resolver.safeExistingPath("handoffs/new.md")).resolves.toBeUndefined();
      await expect(resolver.safeExistingPath("handoffs/new.md")).resolves.toBeUndefined();
      const syncResolver = createProjectPathResolver(root);
      expect(syncResolver.safeExistingPath("handoffs/new.md")).toBeUndefined();
    } finally {
      rmSync(parent, { recursive: true, force: true });
    }
  });
});

describe("matchRegisteredRoots", () => {
  const candidate = (name: string, rootPath: string) => ({ name, rootPath });

  it("matches a moved folder by its folder name or project name, ignoring case", () => {
    const moved = candidate("Atlas", "/old/disk/atlas-app");
    const named = candidate("Atlas-App", "/elsewhere/web");
    const unrelated = candidate("Other", "/old/disk/other");

    expect(matchRegisteredRoots("/new/disk/ATLAS-APP", [unrelated, named, moved], 5)).toEqual({
      items: [moved, named],
      total: 2,
    });
  });

  it("ranks a root containing the path first, nearest root before a farther one", () => {
    const outer = candidate("Mono", "/work/mono");
    const inner = candidate("Mono web", "/work/mono/apps/web");
    const sameName = candidate("Src", "/other/src");

    expect(matchRegisteredRoots("/work/mono/apps/web/src", [sameName, outer, inner], 5)).toEqual({
      items: [inner, outer, sameName],
      total: 3,
    });
  });

  it("matches roots inside a parent folder last, shallowest first", () => {
    const deep = candidate("Deep", "/work/clients/a/deep");
    const shallow = candidate("Shallow", "/work/clients/shallow");

    expect(matchRegisteredRoots("/work/clients", [deep, shallow], 5)).toEqual({ items: [shallow, deep], total: 2 });
  });

  it("treats a trailing separator, backslashes and case alike", () => {
    const windows = candidate("Billing", "c:\\users\\me\\billing");

    expect(matchRegisteredRoots("C:\\Users\\Me\\Billing\\api\\", [windows], 5)).toEqual({ items: [windows], total: 1 });
    expect(matchRegisteredRoots("/home/me/Billing/", [windows], 5)).toEqual({ items: [windows], total: 1 });
  });

  it("does not match a shared prefix, a similar name, or anything from a filesystem root", () => {
    const candidates = [candidate("Atlas", "/work/atlas"), candidate("Root", "/")];

    expect(matchRegisteredRoots("/work/atlas-v2", candidates, 5)).toEqual({ items: [], total: 0 });
    expect(matchRegisteredRoots("/work/atla", candidates, 5)).toEqual({ items: [], total: 0 });
    expect(matchRegisteredRoots("/", candidates, 5)).toEqual({ items: [], total: 0 });
    expect(matchRegisteredRoots("c:\\", [candidate("Drive", "c:\\work\\drive")], 5)).toEqual({ items: [], total: 0 });
  });

  it("orders ties by name and root, returns at most the limit, and counts them all", () => {
    const candidates = [
      candidate("Beta", "/b/app"),
      candidate("Alpha", "/c/app"),
      candidate("Alpha", "/a/app"),
      candidate("Gamma", "/d/app"),
    ];

    expect(matchRegisteredRoots("/new/app", candidates, 3)).toEqual({
      items: [candidates[2], candidates[1], candidates[0]],
      total: 4,
    });
  });
});

describe("ProjectPolicyGate membership", () => {
  const member = (
    name: string,
    status: ProjectRecord["status"],
    followWorktrees: boolean,
    checkoutRoot: string | null = null,
  ) => ({ project: { ...project(status), id: name }, grant: { checkoutRoot, followWorktrees } });
  const check = (members: ReturnType<typeof member>[], same: ReturnType<typeof member>[] = []) =>
    new ProjectPolicyGate({
      readProjectByRootPath: () => undefined,
      readRepositoryProjects: () => ({ same, checkouts: ["/fictional/other"], projects: members }),
    }).check("C:/work/worktree");

  it("gives the folder to the one follower, as that project's status says", () => {
    expect(check([member("a", "tracked", true), member("b", "tracked", false)])).toMatchObject({
      allowed: true,
      member: ["/fictional/other"],
      project: { id: "a" },
    });
    expect(check([member("a", "paused", true)])).toMatchObject({
      allowed: false,
      member: ["/fictional/other"],
      projectStatus: "paused",
    });
  });

  it("gives the folder to the project registered at it by another name, before any of its repository", () => {
    const followers = [member("a", "tracked", true), member("b", "tracked", true)];
    const own = check(followers, [member("own", "tracked", false)]);
    expect(own).toMatchObject({ allowed: true, project: { id: "own" }, registeredAs: expect.any(String) });
    expect(own.member).toBeUndefined();
    expect(check(followers, [member("own", "paused", false)])).toMatchObject({
      allowed: false,
      projectStatus: "paused",
    });
    expect(check([], [member("own", "tracked", false), member("too", "tracked", false)])).toMatchObject({
      allowed: false,
      projectStatus: "unregistered",
      cause: "ambiguous_checkout",
    });
  });

  it("refuses two followers, and names the cause", () => {
    expect(check([member("a", "tracked", true), member("b", "tracked", true)])).toMatchObject({
      allowed: false,
      projectStatus: "unregistered",
      cause: "ambiguous_checkout",
    });
  });

  it("says a member does not follow, and a project inside a granted checkout never does", () => {
    for (const members of [[member("a", "tracked", false)], [member("a", "tracked", true, "C:/work")]]) {
      expect(check(members)).toMatchObject({ allowed: false, cause: "worktree_not_followed" });
    }
  });

  it("is plainly unregistered with no member but ignored ones", () => {
    for (const members of [[], [member("a", "ignored", false)]]) {
      const decision = check(members);
      expect(decision).toMatchObject({ allowed: false, projectStatus: "unregistered" });
      expect(decision.cause).toBeUndefined();
    }
  });
});
