import assert from "node:assert/strict";
import { test } from "node:test";
import { summarize } from "./measure.mjs";

const ok = (at, cloud = "AWS", failedOverFrom = null) => ({ at, ok: true, cloud, failedOverFrom, ms: 10 });
const ko = (at) => ({ at, ok: false, cloud: null, failedOverFrom: null, ms: 10 });

test("measures the outage between two successes", () => {
  const summary = summarize([ok(0), ok(100), ko(200), ko(300), ok(400)]);
  assert.equal(summary.longestOutageMs, 300);
  assert.equal(summary.failed, 2);
});

test("a rescued request is not an outage", () => {
  const summary = summarize([ok(0), ok(100, "Azure", "AWS"), ok(200, "Azure")]);
  assert.equal(summary.longestOutageMs, 0);
  assert.equal(summary.rescued, 1);
  assert.deepEqual(summary.servedBy, { AWS: 1, Azure: 2 });
});

test("an outage that never ends is counted", () => {
  assert.equal(summarize([ok(0), ko(100), ko(900)]).longestOutageMs, 900);
});
