// Draws each request of two measurements as a dot, to compare them.
//   node chaos/chart.mjs        writes docs/outage.svg
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const FROM = 45, TO = 225; // seconds shown
const MAX = 3500; // ms
const COLORS = { AWS: "#ff9f1c", Azure: "#3a9bff", OpenStack: "#b388ff" };
const x = (ms) => 80 + ((ms / 1000 - FROM) / (TO - FROM)) * 1080;
const dots = (requests, top) => requests.map((r) => `M${x(r.at).toFixed(1)} ${(top + 200 - (Math.min(r.ms, MAX) / MAX) * 200).toFixed(1)}h0`).join("");

export function toSvg(panels) {
  const height = 120 + panels.length * 290;
  const body = panels.map(({ title, requests, cutAt }, i) => {
    const top = 130 + i * 290;
    const shown = requests.filter((r) => r.at >= FROM * 1000 && r.at <= TO * 1000);
    const grid = [0, 1000, 2000, 3000].map((ms) => {
      const y = top + 200 - (ms / MAX) * 200;
      return `<path d="M80 ${y}H1160" stroke="#27304d"/><text x="68" y="${y + 4}" text-anchor="end">${ms / 1000} s</text>`;
    }).join("");
    const worst = Math.max(...shown.filter((r) => r.at >= cutAt).map((r) => r.ms));
    return `<text x="32" y="${top - 24}" font-size="18" font-weight="700" fill="#f4f6fc">${title}</text>
<text x="1160" y="${top - 24}" font-size="18" font-weight="700" fill="${worst > 1000 ? "#ff5470" : "#3ddc97"}" text-anchor="end">slowest answer during the outage: ${(worst / 1000).toFixed(1)} s</text>
${grid}<path d="M${x(cutAt).toFixed(1)} ${top - 8}V${top + 200}" stroke="#ff5470" stroke-width="2" stroke-dasharray="5 4"/><text x="${(x(cutAt) + 8).toFixed(1)}" y="${top + 6}" fill="#ff5470">AWS servers destroyed</text>
${Object.entries(COLORS).map(([cloud, color]) => `<path d="${dots(shown.filter((r) => r.cloud === cloud), top)}" stroke="${color}" stroke-width="5" stroke-linecap="round" opacity=".85"/>`).join("\n")}
${[60, 100, 140, 180, 220].map((s) => `<text x="${x(s * 1000).toFixed(1)}" y="${top + 222}" text-anchor="middle">${s} s</text>`).join("")}`;
  });
  const legend = Object.entries(COLORS).map(([cloud, color], i) => `<circle cx="${820 + i * 110}" cy="39" r="6" fill="${color}"/><text x="${833 + i * 110}" y="44" font-size="14">${cloud}</text>`).join("");
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1200 ${height}" font-family="system-ui,Segoe UI,sans-serif" font-size="13" fill="#9aa5c4" role="img" aria-label="Response time of each request during the loss of AWS, before and after request hedging">
<rect width="1200" height="${height}" rx="16" fill="#0b1020"/>
<text x="32" y="46" font-size="24" font-weight="700" fill="#f4f6fc">Losing AWS: each dot is one user request</text>${legend}
${body.join("\n")}
</svg>
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const load = async (name) => (await readFile(new URL(`results/${name}/requests.jsonl`, import.meta.url), "utf8")).trim().split("\n").map((l) => JSON.parse(l));
  await writeFile(new URL("../docs/outage.svg", import.meta.url), toSvg([
    { title: "Before: one cloud at a time, 3 s timeout", requests: await load("1-before"), cutAt: 60000 },
    { title: "After: a second cloud is asked after 0.5 s", requests: await load("2-hedging"), cutAt: 60000 },
  ]));
}
