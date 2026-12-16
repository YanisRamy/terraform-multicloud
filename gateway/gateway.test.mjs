import assert from "node:assert/strict";
import { test } from "node:test";
import { createGateway } from "./gateway.mjs";

console.warn = () => {};

const origins = ["AWS", "Azure", "OpenStack"].map((name) => ({ name, url: `http://${name.toLowerCase()}.test` }));

// Repeatable random numbers
function seeded(seed = 1) {
  return () => (seed = (seed * 16807) % 2147483647) / 2147483647;
}

// By default, the clouds are tried in the order of the list.
function ordered(i = 0) {
  return () => (i++ % origins.length) / origins.length;
}

function setup({ random = ordered() } = {}) {
  const state = { down: new Set(), calls: [], time: 0 };
  const handle = createGateway({
    origins,
    dashboard: "<h1>dashboard</h1>",
    now: () => state.time,
    random,
    fetch: async (url) => {
      const name = origins.find((o) => new URL(o.url).host === url.host).name;
      state.calls.push(name);
      if (state.down.has(name)) throw new Error("connection refused");
      if (state.broken === name) return new Response("", { status: 503 });
      return new Response(`from ${name}`);
    },
  });
  const get = (path = "/", init) => handle(new Request(`http://gateway.test${path}`, init));
  return { state, get };
}

async function count(get, requests) {
  const served = {};
  for (let i = 0; i < requests; i++) {
    const name = (await get()).headers.get("x-served-by");
    served[name] = (served[name] ?? 0) + 1;
  }
  return served;
}

test("spreads requests over the three clouds", async () => {
  const served = await count(setup({ random: seeded() }).get, 3000);
  for (const { name } of origins) assert.ok(Math.abs(served[name] - 1000) < 120, JSON.stringify(served));
});

test("the remaining clouds share the traffic of a failed one equally", async () => {
  const { state, get } = setup({ random: seeded() });
  state.down.add("AWS");
  const served = await count(get, 3000);
  assert.ok(Math.abs(served.Azure - served.OpenStack) < 240, JSON.stringify(served));
});

test("hides the failure of a cloud", async () => {
  const { state, get } = setup();
  state.down.add("AWS");
  const response = await get();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("x-served-by"), "Azure");
  assert.equal(response.headers.get("x-failed-over-from"), "AWS");
});

test("a server error also triggers the failover", async () => {
  const { state, get } = setup();
  state.broken = "AWS";
  assert.equal((await get()).headers.get("x-served-by"), "Azure");
});

test("a failed cloud rests, then comes back", async () => {
  const { state, get } = setup();
  state.down.add("AWS");
  for (let i = 0; i < 9; i++) await get();
  assert.equal(state.calls.filter((name) => name === "AWS").length, 1);

  state.down.clear();
  state.time = 5001;
  assert.equal((await get()).headers.get("x-served-by"), "AWS");
});

test("answers 503 when every cloud is down, and recovers at once", async () => {
  const { state, get } = setup();
  for (const { name } of origins) state.down.add(name);
  assert.equal((await get()).status, 503);
  state.down.clear();
  assert.equal((await get()).status, 200); // no need to wait for the end of the cooldown
});

test("refuses writes, which are not safe to repeat", async () => {
  const { state, get } = setup();
  assert.equal((await get("/", { method: "POST" })).status, 405);
  assert.equal(state.calls.length, 0);
});

test("reports the health of each cloud", async () => {
  const { state, get } = setup();
  state.down.add("Azure");
  const clouds = await (await get("/api/clouds")).json();
  assert.deepEqual(clouds.map((c) => c.healthy), [true, false, true]);
});
