// Spreads requests over the clouds and hides the failure of one of them.
// Uses only web standards, so the same code runs on Cloudflare Workers and Node.

const TIMEOUT_MS = 3000; // a slower cloud counts as failed
const HEDGE_MS = 500; // without an answer by then, another cloud is asked too, and the first answer wins
const COOLDOWN_MS = 5000; // a failed cloud gets no request during this time, then one request tests it

export function createGateway({ origins, dashboard, fetch: fetchOrigin = fetch, now = Date.now, random = Math.random, hedgeMs = HEDGE_MS }) {
  if (!origins?.length) throw new Error("at least one origin is required");

  const retryAt = new Map(); // cloud name => time of the next attempt

  // Random order, so that the remaining clouds share the traffic of a failed one equally.
  // Clouds in cooldown come last: they are tried only if every other one fails.
  function candidates() {
    const shuffled = origins.map((origin) => [random(), origin]).sort(([a], [b]) => a - b).map(([, origin]) => origin);
    const resting = (origin) => (retryAt.get(origin.name) ?? 0) > now();
    return [...shuffled.filter((o) => !resting(o)), ...shuffled.filter(resting)];
  }

  async function call(origin, path, method = "GET", signal = undefined) {
    const response = await fetchOrigin(new URL(path, origin.url), {
      method,
      redirect: "manual",
      signal: AbortSignal.any([AbortSignal.timeout(TIMEOUT_MS), ...(signal ? [signal] : [])]),
    });
    // Reading the body here means that a connection cut in the middle also triggers the failover.
    return { response, body: await response.arrayBuffer() };
  }

  async function attempt(origin, path, method, signal) {
    try {
      const { response, body } = await call(origin, path, method, signal);
      if (response.status >= 500) throw new Error(`status ${response.status}`);
      return { origin, response, body };
    } catch (error) {
      return { origin, error };
    }
  }

  function rest(origin, reason) {
    console.warn(`${origin.name} rests: ${reason}`);
    retryAt.set(origin.name, now() + COOLDOWN_MS);
  }

  async function forward(path, method) {
    const waiting = candidates();
    const running = new Map(); // cloud => its pending answer, in the order of the calls
    const failed = [];
    const abort = new AbortController();

    while (waiting.length || running.size) {
      if (waiting.length) {
        const origin = waiting.shift();
        running.set(origin, attempt(origin, path, method, abort.signal));
      }

      // The next cloud is asked after a failure, or when nobody answered in time.
      let timer;
      const silence = new Promise((resolve) => { timer = setTimeout(resolve, hedgeMs); });
      const result = await Promise.race([...running.values(), ...(waiting.length ? [silence] : [])]);
      clearTimeout(timer);
      if (!result) continue;

      const order = [...running.keys()];
      const slower = order.slice(0, order.indexOf(result.origin));
      running.delete(result.origin);
      if (result.error) {
        rest(result.origin, result.error.message);
        failed.push(result.origin.name);
        continue;
      }

      // Clouds asked before this one are still silent, although they had more time.
      for (const origin of slower) rest(origin, "too slow");
      abort.abort();
      retryAt.delete(result.origin.name);
      return new Response(method === "HEAD" ? null : result.body, {
        status: result.response.status,
        headers: {
          "content-type": result.response.headers.get("content-type") ?? "application/octet-stream",
          "cache-control": "no-store",
          "x-served-by": result.origin.name,
          "x-failed-over-from": [...failed, ...slower.map((origin) => origin.name)].join(","),
        },
      });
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
