import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { connect } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createApiHandler, parseRequestTarget } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const RESPONSE_WAIT_MS = 2_000;
const TARGET_ALPHABET = [
  "/",
  "\\",
  "a",
  ".",
  ":",
  "@",
  "[",
  "]",
  "%",
  "?",
  "#",
  " ",
  "\t",
  "\n",
  "\0",
  "\ud800",
  "http:",
];

const cleanups: Array<() => void> = [];

function randomTargets(count: number): string[] {
  let state = 1736;
  const next = (bound: number): number => {
    state = (state * 48_271) % 2_147_483_647;
    return state % bound;
  };
  return Array.from({ length: count }, () =>
    Array.from({ length: 1 + next(12) }, () => TARGET_ALPHABET[next(TARGET_ALPHABET.length)]).join(""),
  );
}

async function listen(
  listener: (request: IncomingMessage, response: ServerResponse) => Promise<void> | void,
): Promise<number> {
  const server: Server = createServer(listener);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return address.port;
}

function createHandler() {
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  return createApiHandler(store);
}

// Status 0 means the connection ended or stayed silent without a status line.
function statusFor(port: number, target: string, method = "GET"): Promise<number> {
  return new Promise((resolve) => {
    const socket = connect(port, "127.0.0.1");
    let received = "";
    const finish = () => {
      socket.destroy();
      resolve(Number(/^HTTP\/1\.1 (\d{3})/.exec(received)?.[1] ?? 0));
    };
    socket.setTimeout(RESPONSE_WAIT_MS, finish);
    socket.on("data", (chunk) => {
      received += chunk.toString("latin1");
      if (received.includes("\r\n")) finish();
    });
    socket.once("error", finish);
    socket.once("close", finish);
    socket.write(`${method} ${target} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\nConnection: close\r\n\r\n`);
  });
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

describe("request target handling", () => {
  it.each([
    ["GET", "//"],
    ["GET", "//?x=1"],
    ["GET", "///"],
    ["HEAD", "//"],
    ["POST", "//"],
    ["GET", "//a/api/health"],
    ["GET", "http://["],
    ["GET", "http://127.0.0.1/api/health"],
  ])("refuses %s %s, which is not origin-form, and keeps serving", async (method, target) => {
    const port = await listen(createHandler());

    expect(await statusFor(port, target, method)).toBe(400);
    expect(await statusFor(port, "/api/health")).toBe(200);
  });

  it.each(["/\\", "/\\/api/health", "/%zz", "/api/%"])("answers %s and keeps serving", async (target) => {
    const port = await listen(createHandler());

    expect(await statusFor(port, target)).toBeGreaterThanOrEqual(200);
    expect(await statusFor(port, "/api/health")).toBe(200);
  });

  it("settles its promise when the response itself cannot be written", async () => {
    const handler = createHandler();
    const handled: Array<Promise<void>> = [];
    let broken = true;
    const port = await listen((request, response) => {
      if (broken) {
        broken = false;
        response.writeHead = () => {
          throw new Error("write failed");
        };
      }
      const result = handler(request, response);
      handled.push(result);
      result.catch(() => response.destroy());
    });

    await statusFor(port, "/api/health");

    await expect(handled[0]).resolves.toBeUndefined();
    expect(await statusFor(port, "/api/health")).toBe(200);
  });

  it("keeps the host fixed for every string it accepts as a target", () => {
    let accepted = 0;
    for (const target of randomTargets(20_000)) {
      for (const candidate of [target, `/${target}`]) {
        const url = parseRequestTarget(candidate);
        if (!url) continue;
        accepted += 1;
        expect(url.host, JSON.stringify(candidate)).toBe("127.0.0.1");
      }
    }
    expect(accepted).toBeGreaterThan(5_000);
  });
});
