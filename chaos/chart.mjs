// Draws each request of a measurement as a dot.
//   node chaos/chart.mjs        writes docs/outage.svg, and docs/outage-online.svg if that test was run
import { access, readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const FROM = 45, TO = 225; // seconds shown
const MAX = 3500; // ms
const SLOW = 500; // ms: slower answers and failures are always drawn
const COLORS = { AWS: "#ff9f1c", Azure: "#3a9bff", OpenStack: "#b388ff", Failed: "#ff5470" };
const x = (ms) => 80 + ((ms / 1000 - FROM) / (TO - FROM)) * 1080;
const dots = (requests, top) => requests.map((r) => `M${x(r.at).toFixed(1)} ${(top + 200 - (Math.min(r.ms, MAX) / MAX) * 200).toFixed(1)}h0`).join("");

// Above `limit` dots, keeps every slow answer and every failure, and one fast answer out of n.
export function sample(requests, limit) {
  if (!limit || requests.length <= limit) return { requests, sampled: false };
  const kept = requests.filter((r) => !r.ok || r.ms >= SLOW);
  const fast = requests.filter((r) => r.ok && r.ms < SLOW);
  const step = Math.ceil(fast.length / Math.max(limit - kept.length, 1));
  return { requests: [...kept, ...fast.filter((_, i) => i % step === 0)].sort((a, b) => a.at - b.at), sampled: true };
}

export function toSvg(panels) {
  const height = 120 + panels.length * 290;
  const body = panels.map(({ title, requests, cutAt, limit }, i) => {
    const top = 130 + i * 290;
    const inWindow = requests.filter((r) => r.at >= FROM * 1000 && r.at <= TO * 1000);
    const { requests: shown, sampled } = sample(inWindow, limit);
    const grid = [0, 1000, 2000, 3000].map((ms) => {
      const y = top + 200 - (ms / MAX) * 200;
      return `<path d="M80 ${y}H1160" stroke="#27304d"/><text x="68" y="${y + 4}" text-anchor="end">${ms / 1000} s</text>`;
    }).join("");
    const during = inWindow.filter((r) => r.at >= cutAt);
    const worst = Math.max(...during.filter((r) => r.ok).map((r) => r.ms));
    const failed = during.filter((r) => !r.ok).length;
    const verdict = failed ? `${failed} failed requests` : `slowest answer during the outage: ${(worst / 1000).toFixed(1)} s`;
    const groups = Object.entries(COLORS).map(([name, color]) => {
      const mine = shown.filter((r) => (name === "Failed" ? !r.ok : r.ok && r.cloud === name));
      return mine.length ? `<path d="${dots(mine, top)}" stroke="${color}" stroke-width="5" stroke-linecap="round" opacity=".85"/>` : "";
    });
    return `<text x="32" y="${top - 24}" font-size="18" font-weight="700" fill="#f4f6fc">${title}</text>
<text x="1160" y="${top - 24}" font-size="18" font-weight="700" fill="${failed || worst > 1000 ? "#ff5470" : "#3ddc97"}" text-anchor="end">${verdict}</text>
${grid}<path d="M${x(cutAt).toFixed(1)} ${top - 8}V${top + 200}" stroke="#ff5470" stroke-width="2" stroke-dasharray="5 4"/><text x="${(x(cutAt) + 8).toFixed(1)}" y="${top + 6}" fill="#ff5470">AWS servers destroyed</text>
${groups.join("\n")}
${[60, 100, 140, 180, 220].map((s) => `<text x="${x(s * 1000).toFixed(1)}" y="${top + 222}" text-anchor="middle">${s} s</text>`).join("")}${sampled ? `<text x="80" y="${top + 246}">${inWindow.length.toLocaleString("en")} requests. Answers under ${SLOW} ms are sampled</text>` : ""}`;
  });
  const legend = Object.entries(COLORS).map(([name, color], i) => `<circle cx="${720 + i * 110}" cy="39" r="6" fill="${color}"/><text x="${733 + i * 110}" y="44" font-size="14">${name}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 ${height}" font-family="system-ui,Segoe UI,sans-serif" font-size="13" fill="#9aa5c4" role="img" aria-label="Response time of each request during the loss of AWS">
<rect width="1200" height="${height}" rx="16" fill="#0b1020"/>
<text x="32" y="46" font-size="24" font-weight="700" fill="#f4f6fc">Losing AWS: each dot is one user request</text>${legend}
${body.join("\n")}
</svg>
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const path = (name) => new URL(`results/${name}/requests.jsonl`, import.meta.url);
  const load = async (name) => (await readFile(path(name), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  await writeFile(new URL("../docs/outage.svg", import.meta.url), toSvg([
    { title: "Before: one cloud at a time, 3 s timeout", requests: await load("1-before"), cutAt: 60000 },
    { title: "After: a second cloud is asked after 0.5 s", requests: await load("2-hedging"), cutAt: 60000 },
  ]));
  if (await access(path("6-online")).then(() => true, () => false)) {
    await writeFile(new URL("../docs/outage-online.svg", import.meta.url), toSvg([
      { title: "Online: Cloudflare Workers, 100 requests per second", requests: await load("6-online"), cutAt: 60000, limit: 6000 },
    ]));
  }
}
