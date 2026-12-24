import fs from "node:fs/promises";
import path from "node:path";
import {
  aclProblem,
  assertAllowedAction,
  assertWindowsAcl,
  buildLaunchPlan,
  databaseFromSettingsText,
  ensureBundledRuntime,
  installRuntime,
  parseLaunchFile,
  parsePointerText,
  parseRuntimeManifest,
  parseSddl,
  permissionProblem,
  readCurrentRuntimeId,
  renderPosixShim,
  renderWindowsShim,
  resolveDesktopDatabase,
  runLauncher,
  runtimeDirectoryFor,
  type LauncherHost,
} from "../../packages/desktop-core/src/runtime/index.js";
import {
  fixtureAcl,
  fixtureDefinition,
  INERT_LEASE_HOST,
  installFixture,
  makeRoot,
  stageFixture,
} from "./runtime-helpers.js";

type Language = "zh-TW" | "en-US";

const RUNTIME = "rt-1";
const LINUX = { platform: "linux" as const, uid: 1000 };
const USER = "S-1-5-21-1-2-3-1001";
/** The App's pointer file; written by hand because only its refusal texts are under test. */
const POINTER = "desktop-settings-path";

/** Every user-visible runtime message a Linux run can reach, with temporary paths replaced by `<root>`. */
export async function runtimeTranscript(language: Language): Promise<string> {
  const lines: string[] = [];
  const made: string[] = [];
  const say = (name: string, value: unknown): void => {
    let text = typeof value === "string" ? value : (JSON.stringify(value) ?? "undefined");
    for (const root of made) text = text.replaceAll(root, "<root>");
    // Git stores the recorded file with LF; the Windows shim is CRLF.
    text = text.replaceAll("\r\n", "\n");
    // How long an ACL read took differs on every run.
    text = text.replace(/\(\d+(\.\d+)? ms\)/g, "(<ms>)");
    lines.push(`## ${name}`, text);
  };
  const newRoot = async (): Promise<string> => {
    const root = await makeRoot("language");
    made.push(root);
    return root;
  };
  const caught = async (task: () => unknown): Promise<string> => {
    try {
      await task();
      return "(no error)";
    } catch (error) {
      const localized = error as { textIn?: (language: Language) => string; message: string };
      return localized.textIn ? localized.textIn(language) : localized.message;
    }
  };

  async function launch(
    name: string,
    args: readonly string[],
    change: (root: string, directory: string) => Promise<void> = async () => {},
    overrides: Partial<LauncherHost> = {},
  ): Promise<void> {
    const root = await newRoot();
    await installFixture(root, RUNTIME, { commit: true });
    const directory = runtimeDirectoryFor(root, RUNTIME);
    await change(root, directory);
    const stderr: string[] = [];
    const host: LauncherHost = {
      language,
      execPath: path.join(directory, "node/bin/node"),
      versions: { node: "24.0.0" },
      platform: "linux",
      arch: "x64",
      stdout: () => undefined,
      stderr: (text) => void stderr.push(text),
      unsetEnv: () => undefined,
      getEnv: () => undefined,
      setEnv: () => undefined,
      desktopDatabase: () => ({ kind: "none" }),
      setArgv: () => undefined,
      importModule: async () => undefined,
      ...INERT_LEASE_HOST,
      ...overrides,
    };
    const outcome = await runLauncher({ runtimeDirectory: directory, argv: args }, host);
    say(name, `${JSON.stringify(outcome)}\n${stderr.join("")}`);
  }

  const edit = async (file: string, change: (text: string) => string): Promise<void> =>
    fs.writeFile(file, change(await fs.readFile(file, "utf8")));
  const manifestOf = (directory: string): string => path.join(directory, "runtime-manifest.json");

  say("posix shim", renderPosixShim(language));
  say("windows shim", renderWindowsShim());

  await launch("usage", []);
  await launch("action not allowed", ["nope"]);
  await launch("healthy", ["serve"]);
  await launch("current missing", ["serve"], (root) => fs.rm(path.join(root, "current")));
  await launch("current invalid", ["serve"], (root) => fs.writeFile(path.join(root, "current"), "a b\n"));
  await launch("current moved", ["serve"], (root) => fs.writeFile(path.join(root, "current"), "rt-2\n"));
  await launch("hook on a broken runtime", ["codex-finalize-reminder"], (_root, directory) =>
    fs.rm(path.join(directory, "app/hook.js")),
  );
  await launch("manifest missing", ["serve"], (_root, directory) => fs.rm(manifestOf(directory)));
  await launch("manifest not JSON", ["serve"], (_root, directory) => fs.writeFile(manifestOf(directory), "{"));
  await launch("manifest wrong shape", ["serve"], (_root, directory) => fs.writeFile(manifestOf(directory), "{}"));
  await launch("manifest of another runtime", ["serve"], (_root, directory) =>
    edit(manifestOf(directory), (text) => text.replace('"rt-1"', '"rt-9"')),
  );
  await launch("manifest not a file", ["serve"], async (_root, directory) => {
    await fs.rm(manifestOf(directory));
    await fs.mkdir(manifestOf(directory));
  });
  await launch("manifest writable", ["serve"], (_root, directory) => fs.chmod(manifestOf(directory), 0o666));
  await launch("unlisted file", ["serve"], (_root, directory) => fs.writeFile(path.join(directory, "extra"), "x"));
  await launch("size differs", ["serve"], (_root, directory) => fs.appendFile(path.join(directory, "app/mcp.js"), "x"));
  await launch("content differs", ["serve"], (_root, directory) =>
    edit(path.join(directory, "app/mcp.js"), (text) => text.replace("mcp", "pcm")),
  );
  await launch("file writable", ["serve"], (_root, directory) => fs.chmod(path.join(directory, "app/mcp.js"), 0o666));
  await launch("directory writable", ["serve"], (_root, directory) => fs.chmod(path.join(directory, "app"), 0o777));
  await launch("root directory writable", ["serve"], (root) => fs.chmod(path.join(root, "bin"), 0o777));
  await launch("launcher link", ["serve"], async (root) => {
    await fs.rm(path.join(root, "bin"), { recursive: true });
    await fs.symlink("runtimes", path.join(root, "bin"));
  });
  await launch("unlisted link", ["serve"], (_root, directory) =>
    fs.symlink("mcp.js", path.join(directory, "app/link")),
  );
  await launch("escaping link", ["serve"], (_root, directory) =>
    fs.symlink("../../..", path.join(directory, "app/out")),
  );
  await launch("special launch file", ["serve"], (_root, directory) =>
    fs.writeFile(path.join(directory, "runtime-launch.txt"), "a\nb\n"),
  );
  await launch("another executable", ["serve"], async () => {}, { execPath: "/nowhere/node" });
  await launch("settings unusable", ["mcp"], async () => {}, {
    desktopDatabase: () => ({ kind: "invalid", reason: "x" }),
  });
  await launch("lease failure", ["serve"], async () => {}, {
    acquireLease: () => {
      throw new Error("denied");
    },
  });

  say(
    "outside root",
    await caught(async () => {
      const stderr: string[] = [];
      const outcome = await runLauncher({ runtimeDirectory: "/nowhere/rt-1", argv: ["serve"] }, {
        language,
        stderr: (text: string) => void stderr.push(text),
        ...INERT_LEASE_HOST,
      } as unknown as LauncherHost);
      say("outside root output", `${JSON.stringify(outcome)}\n${stderr.join("")}`);
    }),
  );

  const pointerDirectory = await newRoot();
  await fs.mkdir(path.join(pointerDirectory, "current"));
  say("current is a directory", await caught(() => readCurrentRuntimeId(pointerDirectory)));
  say("current cannot be read", await caught(() => readCurrentRuntimeId(`/${"a".repeat(5000)}`)));

  say("unknown action", await caught(() => assertAllowedAction("nope")));
  say(
    "action not provided",
    await caught(() => {
      const definition = fixtureDefinition(RUNTIME);
      const manifest = parseRuntimeManifest({
        manifestVersion: 1,
        runtimeId: RUNTIME,
        runtimeKind: "node",
        executable: definition.executable,
        actions: { mcp: { entry: "app/mcp.js" }, serve: { entry: "app/serve.mjs" } },
        files: [definition.executable, "app/mcp.js", "app/serve.mjs", "launcher.mjs"].map((file) => ({
          path: file,
          size: 1,
          sha256: "0".repeat(64),
        })),
        symlinks: [],
      });
      buildLaunchPlan("/r", manifest, "codex-finalize-reminder", []);
    }),
  );
  say("launch file", await caught(() => parseLaunchFile("")));
  say("pointer text", await caught(() => parsePointerText("a b")));
  say("bad id", await caught(() => runtimeDirectoryFor("/r", "a/b")));

  for (const [name, entry] of [
    ["world writable", { mode: 0o100666, uid: 1000 }],
    ["other owner", { mode: 0o100644, uid: 1001 }],
  ] as const) {
    say(name, permissionProblem(entry, LINUX)?.(language));
  }
  for (const sddl of [
    `O:${USER}G:DUD:NO_ACCESS_CONTROL`,
    `O:BUG:DUD:PAI(A;;FA;;;${USER})`,
    `O:${USER}G:DUD:PAI(A;;FA;;;BU)`,
  ]) {
    say(sddl, aclProblem(parseSddl(sddl), { currentUserSid: USER })?.(language));
  }
  say(
    "ACL unreadable",
    await caught(() =>
      assertWindowsAcl(["C:\\r"], {
        read: async () => {
          throw new Error("blocked");
        },
      }),
    ),
  );
  say(
    "ACL unsafe",
    await caught(() =>
      assertWindowsAcl(["C:\\r"], {
        read: async () => ({ currentUserSid: USER, sddls: [`O:${USER}G:DUD:PAI(A;;FA;;;BU)`] }),
      }),
    ),
  );

  const settingsTexts = ["{", "[]", '{"configVersion":2}', '{"configVersion":1,"desired":{"databasePath":"relative"}}'];
  for (const text of settingsTexts) say(`settings ${text}`, databaseFromSettingsText(text, "linux", language));
  const pointerCases: [string, (root: string) => Promise<void>][] = [
    ["pointer is a link", (root) => fs.symlink("x", path.join(root, POINTER))],
    ["pointer is a directory", (root) => fs.mkdir(path.join(root, POINTER))],
    ["pointer too large", (root) => fs.writeFile(path.join(root, POINTER), "x".repeat(5000))],
    ["pointer relative", (root) => fs.writeFile(path.join(root, POINTER), "relative")],
    [
      "pointer writable",
      async (root) => {
        await fs.writeFile(path.join(root, POINTER), "/x");
        await fs.chmod(path.join(root, POINTER), 0o666);
      },
    ],
    ["settings is a directory", (root) => fs.writeFile(path.join(root, POINTER), root)],
  ];
  for (const [name, arrange] of pointerCases) {
    const root = await newRoot();
    await arrange(root);
    say(name, resolveDesktopDatabase(root, language));
  }
  const unreadable = (failing: string) => ({
    platform: "linux" as const,
    uid: undefined,
    lstat: (file: string) => {
      if (file.endsWith(failing)) throw new Error("EACCES");
      return { isSymbolicLink: () => false, isFile: () => true, size: 1, mode: 0, uid: 0 } as never;
    },
    readFile: () => Buffer.from("/settings.json"),
  });
  say("pointer unreadable", resolveDesktopDatabase("/r", language, unreadable(POINTER)));
  say("settings unreadable", resolveDesktopDatabase("/r", language, unreadable("settings.json")));
  say("pointer of another user", resolveDesktopDatabase("/r", language, { ...unreadable("never"), uid: 5 }));

  const installed = await newRoot();
  await installFixture(installed, RUNTIME, { commit: true });
  say("already installed", await caught(() => installRuntime(installed, fixtureDefinition(RUNTIME), { language })));

  const bundle = await newRoot();
  await stageFixture(bundle, RUNTIME);
  await installFixture(bundle, RUNTIME, { commit: true });
  const bundled = (expectedManifestSha256: string, extra: object = {}) =>
    caught(async () =>
      ensureBundledRuntime(await newRoot(), bundle, {
        language,
        expectedManifestSha256,
        verify: fixtureAcl,
        ...extra,
      }),
    );
  const { createHash } = await import("node:crypto");
  const manifestPath = manifestOf(runtimeDirectoryFor(bundle, RUNTIME));
  const digest = async (): Promise<string> =>
    createHash("sha256")
      .update(await fs.readFile(manifestPath))
      .digest("hex");
  say("bundle hash format", await bundled("abc"));
  say("bundle manifest differs", await bundled("0".repeat(64)));
  say("bundle kind", await bundled(await digest(), { requiredRuntimeKind: "electron-run-as-node" }));
  await fs.writeFile(path.join(runtimeDirectoryFor(bundle, RUNTIME), "app/extra"), "x");
  say("bundle unexpected file", await bundled(await digest()));
  await fs.rm(path.join(runtimeDirectoryFor(bundle, RUNTIME), "app/extra"));
  await fs.rm(path.join(runtimeDirectoryFor(bundle, RUNTIME), "app/mcp.js"));
  say("bundle missing file", await bundled(await digest()));
  await fs.writeFile(manifestPath, "{}");
  say("bundle manifest format", await bundled(await digest()));
  await fs.rm(manifestPath);
  say("bundle manifest unreadable", await bundled("0".repeat(64)));
  await fs.rm(path.join(bundle, "current"));
  say("bundle pointer unreadable", await bundled("0".repeat(64)));

  await Promise.all(made.map((root) => fs.rm(root, { recursive: true, force: true })));
  return `${lines.join("\n")}\n`;
}
