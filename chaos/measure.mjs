// Sends steady traffic to the gateway and measures what users see during a failure.
//   node chaos/measure.mjs <url> [seconds=120] [requests per second=10] [output folder=chaos/results]
// Break a cloud while it runs. Writes requests.jsonl (raw data) and summary.json.
import { mkdir, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

export function summarize(requests) {
  const ok = requests.filter((r) => r.ok);
  const times = ok.map((r) => r.ms).sort((a, b) => a - b);
  const percentile = (p) => (times.length ? times[Math.ceil(times.length * p) - 1] : null);

  // Longest time between two successful requests that had at least one failure between them
  let longestOutage = 0, lastSuccess = requests[0]?.at ?? 0, failing = false;
  for (const r of [...requests].sort((a, b) => a.at - b.at)) {
    if (!r.ok) { failing = true; continue; }
    if (failing) longestOutage = Math.max(longestOutage, r.at - lastSuccess);
    lastSuccess = r.at;
    failing = false;
  }
  if (failing) longestOutage = Math.max(longestOutage, requests.at(-1).at - lastSuccess);

  const servedBy = {};
  for (const r of ok) servedBy[r.cloud] = (servedBy[r.cloud] ?? 0) + 1;
  return {
    requests: requests.length,
    failed: requests.length - ok.length,
    rescued: ok.filter((r) => r.failedOverFrom).length,
    longestOutageMs: longestOutage,
    p50Ms: percentile(0.5),
    p95Ms: percentile(0.95),
    p99Ms: percentile(0.99),
    servedBy,
  };
}

async function run(url, seconds, rate, folder) {
  const start = Date.now(), requests = [], pending = [];
  let simulated = false;
  const send = async () => {
    const at = Date.now() - start;
    const record = { at, ok: false, cloud: null, failedOverFrom: null, ms: null };
    try {
      const response = await fetch(new URL("/status", url), { signal: AbortSignal.timeout(15000) });
      await response.arrayBuffer();
      simulated ||= response.headers.has("x-simulated");
      record.ok = response.ok;
      record.cloud = response.headers.get("x-served-by");
      record.failedOverFrom = response.headers.get("x-failed-over-from") || null;
    } catch {}
    record.ms = Date.now() - start - at;
    requests.push(record);
  };
  // The rate does not depend on the answers: a slow service gets no fewer requests.
  for (let i = 0; i < seconds * rate; i++) {
    const wait = start + (i * 1000) / rate - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    pending.push(send());
  }
  await Promise.all(pending);
  requests.sort((a, b) => a.at - b.at);

  const summary = { url, startedAt: new Date(start).toISOString(), simulated, seconds, rate, ...summarize(requests) };
  await mkdir(folder, { recursive: true });
  await writeFile(`${folder}/requests.jsonl`, requests.map((r) => JSON.stringify(r)).join("\n") + "\n");
  await writeFile(`${folder}/summary.json`, JSON.stringify(summary, null, 2) + "\n");
  console.log(summary);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [url, seconds = 120, rate = 10, folder = "chaos/results"] = process.argv.slice(2);
  if (!url) { console.error("usage: node chaos/measure.mjs <url> [seconds] [rate] [folder]"); process.exit(2); }
  await run(url, Number(seconds), Number(rate), folder);
}
