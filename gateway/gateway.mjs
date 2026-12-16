// Spreads requests over the clouds and hides the failure of one of them.
// Uses only web standards, so the same code runs on Cloudflare Workers and Node.

const TIMEOUT_MS = 3000; // a slower cloud counts as failed
const COOLDOWN_MS = 5000; // a failed cloud gets no request during this time, then one request tests it

export function createGateway({ origins, dashboard, fetch: fetchOrigin = fetch, now = Date.now, random = Math.random }) {
  if (!origins?.length) throw new Error("at least one origin is required");

  const retryAt = new Map(); // cloud name => time of the next attempt

  // Random order, so that the remaining clouds share the traffic of a failed one equally.
  // Clouds in cooldown come last: they are tried only if every other one fails.
  function candidates() {
    const shuffled = origins.map((origin) => [random(), origin]).sort(([a], [b]) => a - b).map(([, origin]) => origin);
    const resting = (origin) => (retryAt.get(origin.name) ?? 0) > now();
    return [...shuffled.filter((o) => !resting(o)), ...shuffled.filter(resting)];
  }

  async function call(origin, path, method = "GET") {
    const response = await fetchOrigin(new URL(path, origin.url), {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    // Reading the body here means that a connection cut in the middle also triggers the failover.
    return { response, body: await response.arrayBuffer() };
  }

  async function forward(path, method) {
    const failed = [];
    for (const origin of candidates()) {
      try {
        const { response, body } = await call(origin, path, method);
        if (response.status >= 500) throw new Error(`status ${response.status}`);
        retryAt.delete(origin.name);
        return new Response(method === "HEAD" ? null : body, {
          status: response.status,
          headers: {
            "content-type": response.headers.get("content-type") ?? "application/octet-stream",
            "cache-control": "no-store",
            "x-served-by": origin.name,
            "x-failed-over-from": failed.join(","),
          },
        });
      } catch (error) {
        console.warn(`${origin.name} failed: ${error.message}`);
        retryAt.set(origin.name, now() + COOLDOWN_MS);
        failed.push(origin.name);
      }
    }
    return json({ error: "no cloud available" }, 503);
  }

  async function clouds() {
    return Promise.all(
      origins.map(async ({ name, url }) => {
        const start = now();
        try {
          const { response } = await call({ url }, "/health");
          return { name, healthy: response.status === 200, ms: now() - start };
        } catch {
          return { name, healthy: false, ms: null };
        }
      }),
    );
  }

  return async function handle(request) {
    const { pathname } = new URL(request.url);
    // Only reads: they can safely be sent again to another cloud.
    if (request.method !== "GET" && request.method !== "HEAD") return json({ error: "method not allowed" }, 405);
    if (pathname === "/dashboard") {
      return new Response(dashboard, { headers: { "content-type": "text/html; charset=utf-8" } });
    }
    if (pathname === "/api/clouds") return json(await clouds());
    return forward(pathname, request.method);
  };
}

function json(value, status = 200) {
  return new Response(JSON.stringify(value), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store" },
  });
}
