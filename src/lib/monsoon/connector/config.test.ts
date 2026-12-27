import { afterEach, describe, expect, it, vi } from "vitest";
import { ALLOWED_REDIRECTS, ORIGIN, RESOURCE, connectorOn, redirectAllowed } from "./config";

afterEach(() => vi.unstubAllEnvs());

describe("connector configuration", () => {
  it("accepts only listed or loopback redirects", () => {
    expect(redirectAllowed(ALLOWED_REDIRECTS[0])).toBe(true);
    expect(redirectAllowed("http://localhost:6274/oauth/callback")).toBe(true);
    expect(redirectAllowed("http://127.0.0.1:33418/cb")).toBe(true);
    expect(redirectAllowed("https://claude.ai.evil.example/api/mcp/auth_callback")).toBe(false);
    expect(redirectAllowed("https://localhost/cb")).toBe(false);
    expect(redirectAllowed("http://user@localhost/cb")).toBe(false);
    expect(redirectAllowed("http://localhost.evil.example/cb")).toBe(false);
    expect(redirectAllowed("not a url")).toBe(false);
  });

  it("refuses a fragment or a password on a loopback redirect", () => {
    expect(redirectAllowed("http://localhost/cb#x")).toBe(false);
    expect(redirectAllowed("http://localhost/cb#")).toBe(false);
    expect(redirectAllowed("http://:secret@127.0.0.1/cb")).toBe(false);
  });

  it("refuses whitespace and control characters, which URL parsing would drop", () => {
    for (const uri of [
      "http://loca\nlhost/cb",
      "http://localhost/c\tb",
      "http://localhost/cb\r",
      " http://localhost/cb",
      "http://localhost/cb\u0000",
      "http://localhost/c\u007fb",
    ])
      expect(redirectAllowed(uri), JSON.stringify(uri)).toBe(false);
  });

  // Every account setting valid, so that only the check under test can turn it off.
  function configureAccounts() {
    vi.stubEnv("MONSOON_SESSION_SECRET", "s".repeat(32));
    vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 1).toString("base64"));
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgres://u:p@127.0.0.1:1/accounts");
  }

  it("is on when the switch says on and accounts are configured", () => {
    configureAccounts();
    vi.stubEnv("MONSOON_CONNECTOR", "on");
    expect(connectorOn()).toBe(true);
  });

  it("is off unless the switch says on", () => {
    configureAccounts();
    for (const value of ["", "ON"]) {
      vi.stubEnv("MONSOON_CONNECTOR", value);
      expect(connectorOn(), value).toBe(false);
    }
  });

  it("is off when accounts are not configured, even with the switch on", () => {
    configureAccounts();
    vi.stubEnv("MONSOON_CONNECTOR", "on");
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "");
    expect(connectorOn()).toBe(false);
  });

  it("builds addresses from configuration", () => {
    vi.stubEnv("MONSOON_CONNECTOR_ORIGIN", "https://example.test/");
    expect(RESOURCE()).toBe("https://example.test/api/mcp");
  });

  it("defaults to the public site", () => {
    vi.stubEnv("MONSOON_CONNECTOR_ORIGIN", "");
    expect(ORIGIN()).toBe("https://quantcloud.com");
  });
});
