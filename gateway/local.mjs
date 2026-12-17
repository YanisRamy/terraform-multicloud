// Runs the gateway on this computer.
//   node gateway/local.mjs                       three SIMULATED clouds. Stop or restart one: curl localhost:9101/toggle
//   ORIGINS='[{"name":"AWS","url":"http://..."}]' node gateway/local.mjs      real ones
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { createGateway } from "./gateway.mjs";

const PORT = Number(process.env.PORT ?? 8090);

function simulateCloud(name, port, delay) {
  let up = true, visits = 0;
  createServer((request, response) => {
    if (request.url === "/toggle") {
      up = !up;
      return response.end(`${name} (simulated) is ${up ? "up" : "down"}\n`);
    }
    if (!up) return request.socket.destroy();
    setTimeout(() => {
      response.setHeader("content-type", "application/json");
      response.end(JSON.stringify({ cloud: name, server: "simulated", database: "ok", visits: request.url === "/status" ? ++visits : visits }));
    }, delay);
  }).listen(port, "127.0.0.1");
  return { name, url: `http://127.0.0.1:${port}` };
}

const origins = process.env.ORIGINS
  ? JSON.parse(process.env.ORIGINS)
  : [simulateCloud("AWS", 9101, 12), simulateCloud("Azure", 9102, 18), simulateCloud("OpenStack", 9103, 15)];

const handle = createGateway({ origins, dashboard: await readFile(new URL("dashboard.html", import.meta.url), "utf8") });

createServer(async (request, response) => {
  const result = await handle(new Request(`http://localhost${request.url}`, { method: request.method }));
  if (!process.env.ORIGINS) response.setHeader("x-simulated", "true"); // keeps test data apart from real results
  response.writeHead(result.status, Object.fromEntries(result.headers));
  response.end(Buffer.from(await result.arrayBuffer()));
}).listen(PORT, "127.0.0.1", () => console.log(`http://localhost:${PORT}/dashboard (${process.env.ORIGINS ? "real" : "SIMULATED"} clouds)`));
