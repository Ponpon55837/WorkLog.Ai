import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

// agent-setup fsyncs every file it writes (crash safety). In one live process that has no observable effect and only costs flush latency, which pushed tests past their 5 s limit on a busy Windows runner.
// The built-in itself is patched, not mocked: a test file's own vi.mock("node:fs") replaces a setup file's mock, and its `importOriginal` would hand it the real fsync back (#656).
fs.fsyncSync = () => undefined;
syncBuiltinESMExports();
