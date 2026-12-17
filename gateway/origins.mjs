// Prints ORIGINS for the gateway, from the Terraform outputs of the stacks given as arguments.
//   node gateway/origins.mjs aws azure openstack
import { execFileSync } from "node:child_process";
import { isIPv4 } from "node:net";
import { pathToFileURL } from "node:url";

const NAMES = { aws: "AWS", azure: "Azure", openstack: "OpenStack" };

// Cloudflare Workers cannot call a bare IP address. sslip.io resolves 192-0-2-1.sslip.io to 192.0.2.1.
export function withHostname(address) {
  const url = new URL(address);
  if (isIPv4(url.hostname)) url.hostname = `${url.hostname.replaceAll(".", "-")}.sslip.io`;
  return url.origin;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const origins = process.argv.slice(2).map((stack) => {
    const cwd = new URL(`../stacks/${stack}/`, import.meta.url);
    const url = execFileSync(process.env.TERRAFORM ?? "terraform", ["output", "-raw", "url"], { cwd, encoding: "utf8" });
    return { name: NAMES[stack], url: withHostname(url) };
  });
  console.log(JSON.stringify(origins));
}
