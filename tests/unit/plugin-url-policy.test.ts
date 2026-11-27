import { describe, expect, test } from "vitest";

import { isDeniedHostname } from "../../packages/plugin-runtime/src/url-policy.ts";

describe("plugin egress destination policy", () => {
  test.each([
    "localhost",
    "localhost.",
    "api.localhost",
    "printer.local",
    "metadata.google.internal",
    "router.home.arpa",
    "intranet",
    "0.0.0.0",
    "10.1.2.3",
    "100.64.0.1",
    "127.0.0.1",
    "169.254.169.254",
    "172.16.0.1",
    "192.0.0.8",
    "192.0.2.10",
    "192.168.1.1",
    "198.18.0.1",
    "198.51.100.1",
    "203.0.113.1",
    "224.0.0.1",
    "255.255.255.255",
    "[::1]",
    "[::]",
    "[::ffff:169.254.169.254]",
    "[::ffff:a9fe:a9fe]",
    "[fd00::1]",
    "[fc00::1]",
    "[fe80::1]",
    "[ff02::1]",
    "[2001:db8::1]",
    "[2001::1]",
    "[2001:2::1]",
    "[2002:7f00:1::1]",
    "[64:ff9b::a9fe:a9fe]",
  ])("denies %s", (hostname) => {
    expect(isDeniedHostname(hostname)).toBe(true);
  });

  test.each([
    "example.com",
    "api.stripe.com",
    "1.1.1.1",
    "8.8.8.8",
    "[2606:4700:4700::1111]",
    "[2001:4860:4860::8888]",
  ])("allows %s", (hostname) => {
    expect(isDeniedHostname(hostname)).toBe(false);
  });
});
