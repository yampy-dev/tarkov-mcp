import assert from "node:assert/strict";
import { afterEach, beforeEach, test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";

const PRAPOR = "a".repeat(24);
const WOODS = "b".repeat(24);
const CUSTOMS = "c".repeat(24);
const FIRST = "1".repeat(24);
const SECOND = "2".repeat(24);
const THIRD = "3".repeat(24);

const task = (id, map, objectiveMaps, requires = []) => ({
  id,
  name: `${id} name`,
  trader: PRAPOR,
  map,
  objectives: objectiveMaps.map((maps, i) => ({ id: `o${i}`, type: "visit", maps })),
  taskRequirements: requires.map((r) => ({ task: r, status: ["complete"] })),
});

const ok = (data, translations = ["$"]) => ({ data, translations });
const fixtures = () => ({
  "/regular/items": ok({ items: {} }),
  "/regular/items_en": ok({}),
  "/regular/hideout": ok({}),
  "/regular/hideout_en": ok({}),
  "/regular/traders": ok({ [PRAPOR]: { id: PRAPOR, name: `${PRAPOR} name` } }),
  "/regular/traders_en": ok({ [`${PRAPOR} name`]: "Prapor" }),
  "/regular/maps": ok({ maps: { [WOODS]: { id: WOODS, name: "w" }, [CUSTOMS]: { id: CUSTOMS, name: "c" } } }),
  "/regular/maps_en": ok({ w: "Woods", c: "Customs" }),
  "/regular/tasks": ok({
    tasks: {
      [FIRST]: task(FIRST, WOODS, [[]]),
      [SECOND]: task(SECOND, null, [[CUSTOMS], [WOODS]], [FIRST]),
      [THIRD]: task(THIRD, CUSTOMS, [[CUSTOMS]]),
    },
  }),
  "/regular/tasks_en": ok({ [`${FIRST} name`]: "First", [`${SECOND} name`]: "Second", [`${THIRD} name`]: "Third" }),
  "/regular/barters": ok([{ id: "barter", trader: PRAPOR, taskUnlock: FIRST, requiredItems: [] }], []),
});

const realFetch = globalThis.fetch;
let api;
let client;
let run = 0;

beforeEach(async () => {
  api = fixtures();
  globalThis.fetch = async (url) => {
    const body = api[new URL(url).pathname];
    return body ? Response.json(body) : new Response("", { status: 404, statusText: "Not Found" });
  };

  const { registerTaskTools } = await import("../dist/tools/tasks.js");
  const { registerBarterTools } = await import("../dist/tools/barters.js");
  const server = new McpServer({ name: "test", version: "0" });
  registerTaskTools(server);
  registerBarterTools(server);
  client = new Client({ name: "test", version: "0" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);
});

afterEach(async () => {
  await client.close();
  globalThis.fetch = realFetch;
});

async function call(name, args) {
  const result = await client.callTool({ name, arguments: args });
  assert.ok(!result.isError, result.content[0].text);
  return JSON.parse(result.content[0].text);
}

test("map filter includes tasks whose objectives, not primary map, are on that map", async () => {
  const names = async (map) => (await call("search_tasks", { map })).map((t) => t.name);
  assert.deepEqual(await names("Woods"), ["First", "Second"]);
  assert.deepEqual(await names("Customs"), ["Second", "Third"]);
});

test("prerequisite tasks are resolved to names", async () => {
  const second = await call("get_task", { idOrName: "Second" });
  assert.deepEqual(second.taskRequirements[0].task, { id: FIRST, name: "First" });
});

test("barters work without a translation dictionary", async () => {
  const [barter] = await call("search_barters", {});
  assert.equal(barter.trader.name, "Prapor");
  assert.equal(barter.taskUnlock.name, "First");
});

// A fresh copy of the cache module per test, so nothing is already cached.
const freshCache = () => import(`../dist/cache.js?run=${++run}`);

test("a failed translation download is reported and not cached", async () => {
  const { getResolvedData } = await freshCache();
  const dictionary = api["/regular/traders_en"];
  delete api["/regular/traders_en"];
  await assert.rejects(getResolvedData("traders", "regular", "en"), /404/);

  api["/regular/traders_en"] = dictionary;
  const traders = await getResolvedData("traders", "regular", "en");
  assert.equal(traders[PRAPOR].name, "Prapor");
});

test("a stalled request times out", async (t) => {
  process.env.TARKOV_TIMEOUT_MS = "50";
  t.after(() => delete process.env.TARKOV_TIMEOUT_MS);
  globalThis.fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      const guard = setTimeout(() => reject(new Error("no timeout was applied")), 1000);
      init?.signal?.addEventListener("abort", () => {
        clearTimeout(guard);
        reject(init.signal.reason);
      });
    });
  const { getResolvedData } = await freshCache();
  await assert.rejects(getResolvedData("traders", "regular", "en"), { name: "TimeoutError" });
});
