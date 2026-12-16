// Cloudflare Workers entry point. ORIGINS is a JSON list: [{"name": "AWS", "url": "http://..."}]
import dashboard from "./dashboard.html";
import { createGateway } from "./gateway.mjs";

let handle; // kept between requests, so that the state of the clouds is too

export default {
  fetch(request, env) {
    handle ??= createGateway({ origins: JSON.parse(env.ORIGINS), dashboard, fetch: (...args) => fetch(...args) });
    return handle(request);
  },
};
