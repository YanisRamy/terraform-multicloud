import assert from "node:assert/strict";
import { test } from "node:test";
import { buildFacts, findProblems, writeReport } from "./report.mjs";

console.warn = () => {};

const ok = (at, cloud, failedOverFrom = null) => ({ at, ok: true, cloud, failedOverFrom, ms: 20 });

// AWS serves at 1 s, fails at 2 s, is tested again at 7 s, and is back at 12.5 s
const requests = [
  ok(1000, "AWS"), ok(2000, "Azure", "AWS"), ok(3000, "Azure"), ok(7000, "OpenStack", "AWS"), ok(12500, "AWS"), ok(13000, "Azure"),
];
const facts = buildFacts(requests);
const good = {
  summary: "AWS failed at 2 s.", impact: "0 failed requests.", detection_and_failover: "2 requests were saved.",
  likely_cause: "Unknown.", actions: ["Check the load balancer."],
};

test("computes when a cloud failed and came back", () => {
  assert.deepEqual(facts.cloud_failures, [{
    cloud: "AWS",
    requests_moved_to_another_cloud: 2,
    longest_absence_s: 11.5,
    absence_started_at_s: 1,
    served_again_at_s: 12.5,
  }]);
  assert.equal(facts.availability_percent, 100);
});

test("a late isolated failover does not extend the absence", () => {
  const steady = Array.from({ length: 50 }, (_, i) => ok(13_500 + i * 1000, "AWS"));
  const [aws] = buildFacts([...requests, ...steady, ok(63_000, "Azure", "AWS"), ok(63_500, "AWS")]).cloud_failures;
  assert.equal(aws.served_again_at_s, 12.5);
  assert.equal(aws.requests_moved_to_another_cloud, 3);
});

test("availability is never rounded up to 100%", () => {
  const many = Array.from({ length: 100_000 }, (_, i) => ok(i, "AWS"));
  many[5] = { at: 5, ok: false, cloud: null, failedOverFrom: null, ms: 1 };
  assert.equal(buildFacts(many).availability_percent, 99.99);
});

test("accepts a report that uses only the facts", () => {
  assert.deepEqual(findProblems(good, facts), []);
});

test("refuses an invented figure", () => {
  assert.deepEqual(findProblems({ ...good, impact: "About 350 users were affected." }, facts), ["the figure 350 is not in the facts"]);
});

test("refuses a report that hides a failure", () => {
  assert.match(findProblems({ ...good, summary: "A cloud failed." }, facts)[0], /AWS is not mentioned/);
});

test("refuses a missing section", () => {
  assert.match(findProblems({ ...good, actions: [] }, facts)[0], /actions/);
});

test("asks again with the reasons, then succeeds", async () => {
  const answers = ["not json", JSON.stringify({ ...good, impact: "42% of users." }), "```json\n" + JSON.stringify(good) + "\n```"];
  const seen = [];
  const { attempt } = await writeReport(facts, async (messages) => { seen.push(messages.at(-1).content); return answers.shift(); });
  assert.equal(attempt, 3);
  assert.match(seen[2], /42 is not in the facts/);
});

test("gives up rather than publish a wrong report", async () => {
  await assert.rejects(writeReport(facts, async () => "{}"), /no acceptable report/);
});
