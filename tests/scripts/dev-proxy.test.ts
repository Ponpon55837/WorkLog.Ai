// The dev server passes `/api` on to the API: an answer the API cuts off ends for the page too, any other one whole.
import { createServer, request, type Server, type ServerResponse } from "node:http";
import { createRequire } from "node:module";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { afterEach, expect, it } from "vitest";

const WEB = resolve(import.meta.dirname, "../../apps/web");
const undo: Array<() => unknown> = [];
afterEach(async () => {
  for (const step of undo.splice(0).reverse()) await step();
});

async function listening(server: Server): Promise<number> {
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return (server.address() as AddressInfo).port;
}

/** The dev server's port, its own proxy settings in front of an API that answers with `answer`. */
async function devServer(answer: (response: ServerResponse) => void): Promise<number> {
  const api = createServer((_request, response) => answer(response));
  process.env.WORK_INTELLIGENCE_API_PORT = String(await listening(api));
  undo.push(() => {
    delete process.env.WORK_INTELLIGENCE_API_PORT;
    api.closeAllConnections();
    api.close();
  });
  const vite = await import(pathToFileURL(createRequire(join(WEB, "package.json")).resolve("vite")).href);
  const { config } = await vite.loadConfigFromFile(
    { command: "serve", mode: "development" },
    join(WEB, "vite.config.ts"),
    WEB,
    "silent",
  );
  const server = await vite.createServer({
    root: WEB,
    configFile: false,
    logLevel: "silent",
    optimizeDeps: { noDiscovery: true },
    server: { proxy: config.server.proxy, middlewareMode: false, port: 0, host: "127.0.0.1", hmr: false, watch: null },
  });
  undo.push(() => server.close());
  await server.listen();
  return (server.httpServer.address() as AddressInfo).port;
}

/** How the answer ended for the page, and what it had got by then. */
function read(port: number): Promise<{ whole: boolean; text: string }> {
  return new Promise((done, failed) => {
    request({ port, host: "127.0.0.1", path: "/api/events", agent: false }, (answer) => {
      let text = "";
      answer.setEncoding("utf8").on("data", (part: string) => (text += part));
      answer.on("error", () => {});
      answer.on("close", () => done({ whole: answer.complete, text }));
    })
      .on("error", failed)
      .end();
  });
}

it("ends the page's event stream when the API stops in the middle of it", async () => {
  const port = await devServer((response) => {
    response.writeHead(200, { "content-type": "text/event-stream" }).write("data: hi\n\n");
    setTimeout(() => response.destroy(), 50);
  });
  expect(await read(port)).toEqual({ whole: false, text: "data: hi\n\n" });
});

it("passes an answer that ends by itself on whole", async () => {
  const port = await devServer((response) => {
    response.writeHead(200).write("first ");
    setTimeout(() => response.end("last"), 50);
  });
  expect(await read(port)).toEqual({ whole: true, text: "first last" });
});
