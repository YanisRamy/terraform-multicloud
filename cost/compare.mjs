// Compares the cost of the three stacks, from cost/prices.json.
//   node cost/compare.mjs        writes docs/cost.md and docs/cost.svg
import { readFile, writeFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const HOURS = 730; // per month
const COLORS = { Servers: "#3a9bff", Database: "#b388ff", "Load balancer": "#ff9f1c", "Outbound access": "#3ddc97", "Public addresses": "#ffd166", Disks: "#ff7eb6" };

export function compute({ usdPerEuro, clouds }) {
  return clouds.map(({ name, region, currency, items }) => {
    const rate = currency === "USD" ? usdPerEuro : 1;
    const categories = {};
    for (const { category, quantity, hourly, monthly } of items) {
      categories[category] = (categories[category] ?? 0) + (quantity * (hourly ?? monthly / HOURS)) / rate;
    }
    return { name, region, categories, hourly: Object.values(categories).reduce((a, b) => a + b, 0) };
  });
}

const euro = (value, digits) => `€${value.toFixed(digits)}`;

export function toMarkdown(results, { date, usdPerEuro, sources }) {
  const names = Object.keys(COLORS);
  const line = (cells) => `| ${cells.join(" | ")} |`;
  return `# Cost comparison

The same application, with the sizes used in this repository. Public prices without tax or free tier, read on ${date}.
AWS prices are converted at ${usdPerEuro} USD per euro (European Central Bank).

![Monthly cost by cloud](cost.svg)

${line(["Per month", ...results.map((r) => `${r.name} (${r.region})`)])}
${line(["---", ...results.map(() => "---:")])}
${names.map((n) => line([n, ...results.map((r) => euro((r.categories[n] ?? 0) * HOURS, 2))])).join("\n")}
${line(["**Total per month**", ...results.map((r) => `**${euro(r.hourly * HOURS, 2)}**`)])}
${line(["Total per hour", ...results.map((r) => euro(r.hourly, 3))])}

## How to read it

- **The services are not equivalent.** AWS and Azure manage the database: backups, updates, recovery. On OpenStack it is a
  plain server, and that work is yours. The lower price does not include it.
- **The servers differ too:** 2 vCPU and 1 GB of memory on AWS and Azure, 1 vCPU and 2 GB on OpenStack.
- **Network equipment costs more than the servers** on AWS and Azure at this small scale.
- Not included: network traffic, load balancer capacity units, logs, secrets and backups beyond the free allowance.

Sources: ${sources.map(([name, url]) => `[${name}](${url})`).join(", ")}.
`;
}

export function toSvg(results) {
  const max = Math.max(...results.map((r) => r.hourly * HOURS)), scale = 620 / max;
  const bars = results.map((r, i) => {
    const y = 96 + i * 84;
    let x = 170;
    const parts = Object.keys(COLORS).filter((n) => r.categories[n]).map((n) => {
      const width = r.categories[n] * HOURS * scale;
      const part = `<rect x="${x.toFixed(1)}" y="${y}" width="${Math.max(width - 2, 1).toFixed(1)}" height="48" rx="4" fill="${COLORS[n]}"/>`;
      x += width;
      return part;
    });
    return `<text x="32" y="${y + 22}" font-size="18" font-weight="700" fill="#f4f6fc">${r.name}</text><text x="32" y="${y + 42}" font-size="13" fill="#9aa5c4">${r.region}</text>${parts.join("")}<text x="${(x + 12).toFixed(1)}" y="${y + 31}" font-size="20" font-weight="700" fill="#f4f6fc">${euro(r.hourly * HOURS, 0)}</text>`;
  });
  const legend = Object.entries(COLORS).map(([n, c], i) => `<rect x="${32 + i * 146}" y="364" width="12" height="12" rx="3" fill="${c}"/><text x="${50 + i * 146}" y="375" font-size="13" fill="#9aa5c4">${n}</text>`);
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 920 400" font-family="system-ui,Segoe UI,sans-serif" role="img" aria-label="Monthly cost by cloud: ${results.map((r) => `${r.name} ${euro(r.hourly * HOURS, 0)}`).join(", ")}">
<rect width="920" height="400" rx="16" fill="#0b1020"/>
<text x="32" y="50" font-size="24" font-weight="700" fill="#f4f6fc">Same application, monthly cost by cloud</text>
${bars.join("\n")}
${legend.join("")}
</svg>
`;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const prices = JSON.parse(await readFile(new URL("prices.json", import.meta.url), "utf8"));
  const results = compute(prices);
  await writeFile(new URL("../docs/cost.md", import.meta.url), toMarkdown(results, prices));
  await writeFile(new URL("../docs/cost.svg", import.meta.url), toSvg(results));
  console.table(results.map((r) => ({ cloud: r.name, hour: r.hourly.toFixed(4), month: (r.hourly * HOURS).toFixed(2) })));
}
