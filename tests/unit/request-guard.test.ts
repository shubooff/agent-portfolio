import { describe, expect, it } from "vitest";
import { loopbackHost } from "../../src/lib/agent/request-guard";

// The live endpoint answers only a request whose `Host` names this machine. The match is exact, so
// nothing a URL parser would rewrite gets through.

describe("loopbackHost", () => {
  it.each([
    ["localhost:3000", "localhost:3000"],
    ["LOCALHOST:3000", "localhost:3000"],
    ["127.0.0.1:3000", "127.0.0.1:3000"],
    ["[::1]:3000", "[::1]:3000"],
    ["localhost", "localhost"],
    ["127.0.0.1:65535", "127.0.0.1:65535"],
  ])("accepts %s", (host, expected) => {
    expect(loopbackHost(host)).toBe(expected);
  });

  it.each([
    null,
    "",
    "example.com",
    "localhost.:3000",
    "localhost.example.com",
    "127.1:3000",
    "2130706433",
    "0x7f.0.0.1",
    "%6cocalhost",
    "user@localhost:3000",
    "localhost:3000/path",
    "localhost:",
    "localhost:03000",
    "localhost:65536",
    "[::ffff:127.0.0.1]",
    "192.168.1.20:3000",
    "local host",
  ])("refuses %s", (host) => {
    expect(loopbackHost(host)).toBeNull();
  });
});
