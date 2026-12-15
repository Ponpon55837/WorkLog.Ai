/**
 * Whether this script was started from the command line, not imported: `import.meta.main`, which Node defines as
 * realpath(argv[1]) = realpath(module). A comparison of path strings is false behind a symlink (/var on macOS), and the
 * script then does nothing and exits 0. Node before 24.2 leaves it undefined, which would read as "imported": throw
 * instead, so a gate never passes by not running. This is the one place that checks that.
 *
 * @param {ImportMeta} meta pass `import.meta`
 * @returns {boolean}
 */
export function isMainModule(meta) {
  if (typeof meta.main !== "boolean")
    throw new Error("Node.js 24.2 or newer is required: import.meta.main is not defined.");
  return meta.main;
}
