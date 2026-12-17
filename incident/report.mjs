// Writes an incident report from the raw data of chaos/measure.mjs.
//   LLM_API_KEY=... node incident/report.mjs [folder=chaos/results]
//
// Language models can invent figures. So here:
// - the code computes every fact, and the model only explains them;
// - a report that contains a figure absent from the facts is refused.
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { summarize } from "../chaos/measure.mjs";

const URL_ = process.env.LLM_BASE_URL ?? "https://oai.endpoints.kepler.ai.cloud.ovh.net/v1"; // any OpenAI-compatible API
const MODEL = process.env.LLM_MODEL ?? "gpt-oss-120b";
const ATTEMPTS = 3;
const SECTIONS = ["summary", "impact", "detection_and_failover", "likely_cause", "actions"];

const second = (ms) => Math.round(ms / 100) / 10;

const lost = (request, cloud) => request.failedOverFrom?.split(",").includes(cloud);

// For each cloud that lost requests: how many, and its longest absence from the traffic
export function findFailures(requests) {
  const end = requests.at(-1).at;
  return [...new Set(requests.flatMap((r) => r.failedOverFrom?.split(",") ?? []))].filter(Boolean).map((cloud) => {
    const failovers = requests.filter((r) => lost(r, cloud));
    const served = requests.filter((r) => r.cloud === cloud).map((r) => r.at);
    let longest = null;
    for (let i = 0; i < served.length; i++) {
      const from = served[i], to = served[i + 1] ?? null;
      const length = (to ?? end) - from;
      if (failovers.some((r) => r.at > from && r.at < (to ?? Infinity)) && length > (longest?.length ?? -1)) longest = { from, to, length };
    }
    return {
      cloud,
      requests_moved_to_another_cloud: failovers.length,
      longest_absence_s: longest && second(longest.length),
      absence_started_at_s: longest && second(longest.from),
      served_again_at_s: longest?.to == null ? null : second(longest.to),
    };
  });
}

export function buildFacts(requests) {
  const s = summarize(requests);
  return {
    duration_s: Math.round(requests.at(-1).at / 1000),
    requests_total: s.requests,
    requests_failed_for_users: s.failed,
    requests_saved_by_failover: s.rescued,
    availability_percent: Math.floor((1e4 * (s.requests - s.failed)) / s.requests) / 100,
    longest_outage_for_users_s: second(s.longestOutageMs),
    response_time_ms: { p50: s.p50Ms, p95: s.p95Ms, p99: s.p99Ms, slowest: Math.max(...requests.filter((r) => r.ok).map((r) => r.ms)) },
    requests_served_by_cloud: s.servedBy,
    cloud_failures: findFailures(requests),
  };
}

const numbers = (text) => (text.match(/\d+(?:[.,]\d+)*/g) ?? []).map((n) => Number(n.replace(/,(?=\d{3}\b)/g, "").replace(",", ".")));

// Returns the reasons to refuse a report. An empty list means that it is accepted.
export function findProblems(report, facts) {
  const problems = [];
  for (const section of SECTIONS) {
    const value = section === "actions" ? report?.actions?.join?.(" ") : report?.[section];
    if (typeof value !== "string" || !value.trim()) problems.push(`section "${section}" is missing`);
  }
  if (problems.length) return problems;

  const known = new Set(numbers(JSON.stringify(facts)));
  const text = SECTIONS.map((s) => (s === "actions" ? report.actions.join("\n") : report[s])).join("\n");
  for (const n of new Set(numbers(text))) {
    if (!known.has(n)) problems.push(`the figure ${n} is not in the facts`);
  }
  for (const { cloud } of facts.cloud_failures) {
    if (!text.includes(cloud)) problems.push(`the failure of ${cloud} is not mentioned`);
  }
  return problems;
}

const PROMPT = `You write the incident report of a web service that runs on several clouds behind a failover gateway.
You receive facts measured by a program, from the point of view of the users. Times are in seconds since the start.

Rules:
- Use only these facts. Never compute, round or estimate a new figure, and do not number the actions.
- The facts do not show the root cause: say so, and name what to check to find it.
- A short absence of a cloud that lost few requests can be one slow answer: do not call it an outage.
- "requests_saved_by_failover" are requests that failed on a cloud and succeeded on another: users saw no error.
- Be factual and short. Write for engineers and for a manager.

Answer with a JSON object only:
{"summary": "...", "impact": "...", "detection_and_failover": "...", "likely_cause": "...", "actions": ["...", "..."]}`;

async function ask(messages, retries = 3) {
  const response = await fetch(`${URL_}/chat/completions`, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(process.env.LLM_API_KEY ? { authorization: `Bearer ${process.env.LLM_API_KEY}` } : {}),
    },
    body: JSON.stringify({ model: MODEL, messages, temperature: 0.2, max_tokens: 3000 }),
    signal: AbortSignal.timeout(120_000),
  });
  if (response.status === 429 && retries > 0) {
    const wait = Math.min(Number(response.headers.get("retry-after")) || 60, 120);
    console.warn(`rate limit reached, new attempt in ${wait} s`);
    await new Promise((resolve) => setTimeout(resolve, wait * 1000));
    return ask(messages, retries - 1);
  }
  if (!response.ok) throw new Error(`the model answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
  return (await response.json()).choices[0].message.content ?? "";
}

export async function writeReport(facts, askModel = ask) {
  const messages = [
    { role: "system", content: PROMPT },
    { role: "user", content: JSON.stringify(facts, null, 2) },
  ];
  let problems = [];
  for (let attempt = 1; attempt <= ATTEMPTS; attempt++) {
    const answer = await askModel(messages);
    let report = null;
    try { report = JSON.parse(answer.slice(answer.indexOf("{"), answer.lastIndexOf("}") + 1)); } catch {}
    problems = report ? findProblems(report, facts) : ["the answer is not valid JSON"];
    if (!problems.length) return { report, attempt };
    console.warn(`attempt ${attempt} refused: ${problems.join("; ")}`);
    messages.push({ role: "assistant", content: answer }, { role: "user", content: `Refused: ${problems.join("; ")}. Correct it.` });
  }
  throw new Error(`no acceptable report after ${ATTEMPTS} attempts: ${problems.join("; ")}`);
}

export function toMarkdown({ report, attempt }, facts, source) {
  const rows = [
    ["Availability for users", `${facts.availability_percent}%`],
    ["Failed requests", `${facts.requests_failed_for_users} of ${facts.requests_total}`],
    ["Requests saved by the failover", facts.requests_saved_by_failover],
    ["Longest outage for users", `${facts.longest_outage_for_users_s} s`],
    ["Response time (p95)", `${facts.response_time_ms.p95} ms`],
    ...facts.cloud_failures.map((f) => [
      f.cloud,
      `${f.requests_moved_to_another_cloud} requests moved to another cloud, longest absence ${f.longest_absence_s} s` +
        (f.served_again_at_s === null ? ", no recovery during the test" : ""),
    ]),
  ];
  return `# Incident report

> Source: ${source}. The figures of the table are computed from the raw data. The text is written by a language model
> (${MODEL}), accepted at attempt ${attempt}: every figure in it was found in the facts. Its reasoning still needs a human review.

| Measure | Value |
| --- | --- |
${rows.map(([a, b]) => `| ${a} | ${b} |`).join("\n")}

## Summary

${report.summary}

## Impact

${report.impact}

## Detection and failover

${report.detection_and_failover}

## Likely cause

${report.likely_cause}

## Actions

${report.actions.map((a) => `- ${a}`).join("\n")}
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const folder = process.argv[2] ?? "chaos/results";
  const requests = (await readFile(`${folder}/requests.jsonl`, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  const { url, startedAt, simulated } = JSON.parse(await readFile(`${folder}/summary.json`, "utf8"));
  const facts = buildFacts(requests);
  const result = await writeReport(facts);
  await writeFile(`${folder}/incident.md`, toMarkdown(result, facts, `${simulated ? "SIMULATED clouds" : url}, ${startedAt}`));
  console.log(`${folder}/incident.md written, accepted at attempt ${result.attempt}`);
}
