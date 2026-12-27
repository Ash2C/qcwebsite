import { randomBytes } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as register } from "../api/monsoon/connector/register/route";
import { POST as token } from "../api/monsoon/connector/token/route";
import { GET as authorizationServer } from "./oauth-authorization-server/route";
import { GET as protectedResourceForMcp } from "./oauth-protected-resource/api/mcp/route";
import { GET as protectedResource } from "./oauth-protected-resource/route";

const post = (body: string, type: string) =>
  new Request("http://internal.host/x", { method: "POST", body, headers: { "Content-Type": type } });

describe("connector discovery documents", () => {
  beforeEach(() => {
    vi.stubEnv("MONSOON_CONNECTOR", "on");
    vi.stubEnv("MONSOON_CONNECTOR_ORIGIN", "https://example.test");
    vi.stubEnv("MONSOON_MASTER_KEY", randomBytes(32).toString("base64"));
    vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
    // Never opened: these answers touch no database.
    vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/none");
  });
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("the metadata names the configured origin", async () => {
    for (const get of [protectedResource, protectedResourceForMcp]) {
      const res = await get();
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        resource: "https://example.test/api/mcp",
        authorization_servers: ["https://example.test"],
        bearer_methods_supported: ["header"],
      });
    }
    const res = await authorizationServer();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      issuer: "https://example.test",
      authorization_endpoint: "https://example.test/api/monsoon/connector/authorize",
      token_endpoint: "https://example.test/api/monsoon/connector/token",
      registration_endpoint: "https://example.test/api/monsoon/connector/register",
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code", "refresh_token"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
      authorization_response_iss_parameter_supported: true,
    });
  });

  it("every address answers 404 when the switch is off", async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "");
    const answers = [
      await protectedResource(),
      await protectedResourceForMcp(),
      await authorizationServer(),
      await register(post("{}", "application/json")),
      await token(post("grant_type=refresh_token", "application/x-www-form-urlencoded")),
    ];
    expect(answers.map((r) => r.status)).toEqual([404, 404, 404, 404, 404]);
  });
});
