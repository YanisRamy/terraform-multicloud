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

function setup({ random = ordered(), ...options } = {}) {
  const state = { down: new Set(), calls: [], time: 0, delays: {} };
  const handle = createGateway({
    origins,
    dashboard: "<h1>dashboard</h1>",
    now: () => state.time,
    random,
    hedgeMs: 30,
    ...options,
    fetch: async (url, { signal }) => {
      const name = origins.find((o) => new URL(o.url).host === url.host).name;
      state.calls.push(name);
      if (state.delays[name]) {
        await new Promise((resolve, reject) => {
          const timer = setTimeout(resolve, state.delays[name]);
          signal.addEventListener("abort", () => { clearTimeout(timer); reject(signal.reason); });
        });
      }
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

test("does not wait for a silent cloud: the next one is asked, and answers", async () => {
  const { state, get } = setup();
  state.delays.AWS = 2000;
  const start = Date.now();
  const response = await get();
  assert.equal(response.headers.get("x-served-by"), "Azure");
  assert.equal(response.headers.get("x-failed-over-from"), "AWS");
  assert.ok(Date.now() - start < 500, "the answer must not wait for AWS");

  await get();
  assert.equal(state.calls.filter((name) => name === "AWS").length, 1, "the silent cloud must rest");
});

test("keeps the first cloud when it answers before the second", async () => {
  const { state, get } = setup();
  state.delays = { AWS: 60, Azure: 2000 };
  const response = await get();
  assert.equal(response.headers.get("x-served-by"), "AWS");
  assert.equal(response.headers.get("x-failed-over-from"), "");

  state.delays = {};
  state.down.add("AWS").add("OpenStack");
  state.calls.length = 0;
  await get();
  assert.deepEqual(state.calls, ["AWS", "Azure"], "Azure had less time, so it must not rest");
});

test("asks a single cloud when it answers in time", async () => {
  const { state, get } = setup();
  state.delays.AWS = 5;
  await get();
  assert.deepEqual(state.calls, ["AWS"]);
});

test("two silent clouds do not stop the third", async () => {
  const { state, get } = setup();
  state.delays = { AWS: 2000, Azure: 2000 };
  const response = await get();
  assert.equal(response.headers.get("x-served-by"), "OpenStack");
  assert.equal(response.headers.get("x-failed-over-from"), "AWS,Azure");
});

test("a storm of slow answers cannot multiply the load", async () => {
  const { state, get } = setup();
  state.delays = { AWS: 60, Azure: 60, OpenStack: 60 };
  await Promise.all(Array.from({ length: 100 }, () => get()));
  // Without a budget, each request would ask the three clouds: 300 calls.
  assert.ok(state.calls.length <= 100 + 10, `${state.calls.length} calls`);
});

test("without budget, a failed request is refused at once instead of adding load", async () => {
  const { state, get } = setup({ retryBurst: 0, retryRatio: 0 });
  state.down.add("AWS");
  const response = await get();
  assert.equal(response.status, 503);
  assert.deepEqual(state.calls, ["AWS"]);
});

test("the budget refills with the traffic", async () => {
  const { state, get } = setup({ retryBurst: 1, retryRatio: 0.5 });
  state.delays = { AWS: 60 };
  assert.equal((await get()).headers.get("x-served-by"), "Azure"); // spends the burst
  state.delays = {};
  await get(); // + 0.5
  state.delays = { AWS: 60, Azure: 60 };
  state.time = 10_000; // AWS rested long enough
  state.calls.length = 0;
  await get(); // + 0.5: one extra call allowed again
  assert.equal(state.calls.length, 2);
});
