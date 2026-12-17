import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { compute, toMarkdown, toSvg } from "./compare.mjs";

test("converts currencies and monthly prices", () => {
  const [a, b] = compute({
    usdPerEuro: 1.25,
    clouds: [
      { name: "A", region: "x", currency: "USD", items: [{ category: "Servers", quantity: 2, hourly: 0.125 }] },
      { name: "B", region: "y", currency: "EUR", items: [{ category: "Disks", quantity: 1, monthly: 73 }, { category: "Disks", quantity: 1, hourly: 0.1 }] },
    ],
  });
  assert.equal(a.hourly, 0.2);
  assert.ok(Math.abs(b.hourly - 0.2) < 1e-9);
});

test("the published report matches the prices", async () => {
  const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
  const prices = JSON.parse(await read("prices.json"));
  assert.equal(await read("../docs/cost.md"), toMarkdown(compute(prices), prices));
  assert.equal(await read("../docs/cost.svg"), toSvg(compute(prices)));
});
