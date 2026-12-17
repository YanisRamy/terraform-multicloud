import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { sample, toSvg } from "./chart.mjs";

const request = (at, ms, ok = true) => ({ at, ms, ok, cloud: ok ? "AWS" : null });

test("sampling keeps every slow answer and every failure", () => {
  const requests = [...Array.from({ length: 10_000 }, (_, i) => request(i, 50)), request(20_000, 900), request(20_001, 30, false)];
  const { requests: shown, sampled } = sample(requests, 1000);
  assert.ok(sampled);
  assert.ok(shown.length <= 1002);
  assert.ok(shown.some((r) => r.ms === 900) && shown.some((r) => !r.ok));
});

test("a small measurement is not sampled", () => {
  assert.equal(sample([request(1, 10)], 1000).sampled, false);
});

test("failed requests are drawn and counted", () => {
  const svg = toSvg([{ title: "t", cutAt: 60_000, requests: [request(70_000, 100), request(80_000, 300, false)] }]);
  assert.match(svg, /1 failed requests/);
  assert.match(svg, /stroke="#ff5470" stroke-width="5"/);
});

test("the published chart matches the raw data", async () => {
  const load = async (name) => (await readFile(new URL(`results/${name}/requests.jsonl`, import.meta.url), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  const published = await readFile(new URL("../docs/outage.svg", import.meta.url), "utf8");
  assert.equal(published, toSvg([
    { title: "Before: one cloud at a time, 3 s timeout", requests: await load("1-before"), cutAt: 60000 },
    { title: "After: a second cloud is asked after 0.5 s", requests: await load("2-hedging"), cutAt: 60000 },
  ]));
});
