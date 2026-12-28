import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { describe, expect, it } from "vitest";
import { registerToolContractsResource } from "../../apps/mcp/src/agent-resources.js";

type Operation = Parameters<typeof registerToolContractsResource>[1][number];

describe("registering the tool contract resources", () => {
  it("converts no schema until one of them is read", () => {
    const unread = new Proxy(
      {},
      {
        get: () => {
          throw new Error("the schema was converted while the server started");
        },
      },
    );
    const operation = { name: "work_probe", dispatcherName: "work_read", schema: unread } as Operation;
    const registered: string[] = [];
    const server = { registerResource: (name: string) => registered.push(name) } as unknown as McpServer;

    registerToolContractsResource(server, [operation]);

    expect(registered).toEqual(["tool-contracts", "tool-contract"]);
  });
});
