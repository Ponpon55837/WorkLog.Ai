// What REST answers of a record whose title held a block that another computer hid (#659). Synthetic data only.
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, expect, it } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { ExchangedRecord, type Computer } from "../helpers/exchanged-record.js";

const SECRET = "quokkaVaultPhrase";
const BLOCK = `<private>${SECRET}</private>`;

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function answers(made: ExchangedRecord, on: Computer): Promise<string> {
  const server = createServer(createApiHandler(on.store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  const texts: string[] = [];
  for (const path of [
    "/api/sessions",
    `/api/sessions/${made.sessionId}`,
    "/api/insights/timeline",
    "/api/reports?period=month&date=2031-01-01",
    "/api/reports/lists/sessions?period=month&date=2031-01-01",
    "/api/reports/lists/evidence?period=month&date=2031-01-01",
    "/api/search?q=quokka", // the answer repeats the words asked for, so not the whole secret
  ]) {
    const response = await fetch(`http://127.0.0.1:${port}${path}`);
    expect(response.status, path).toBe(200);
    texts.push(await response.text());
  }
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return texts.join("\n");
}

it("shows the block nowhere once the record was exchanged", async () => {
  const made = new ExchangedRecord(["one", "two"]);
  cleanups.push(() => made.close());
  const [one, two] = made.computers as [Computer, Computer];
  made.finish(one, { title: `Deploy ${BLOCK} here` });
  made.finish(two, { title: `Ship ${BLOCK} there` });
  expect(await answers(made, one)).toContain(SECRET);
  made.take(one, two);
  made.retitle(two, `Ship ${BLOCK} later`, true);
  made.take(one, two);
  made.take(two, one);
  for (const on of [one, two]) {
    const said = await answers(made, on);
    expect(said, on.name).toContain("Ship [REDACTED:private_block] later");
    expect(said, on.name).toContain("Deploy [REDACTED:private_block] here");
    expect(said, on.name).not.toContain(SECRET);
  }
});
