import assert from "node:assert/strict";
import { test } from "node:test";
import { withHostname } from "./origins.mjs";

test("gives a name to a bare IP address", () => {
  assert.equal(withHostname("http://192.0.2.1"), "http://192-0-2-1.sslip.io");
});

test("keeps an address that already has a name", () => {
  assert.equal(withHostname("http://app.example.com"), "http://app.example.com");
});
