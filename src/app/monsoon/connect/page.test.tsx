import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { signSession } from "@/lib/monsoon/auth";
import { consentBinding, signPending } from "@/lib/monsoon/connector/oauth";

const jar = new Map<string, string>();
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: (name: string) => (jar.has(name) ? { value: jar.get(name) } : undefined) }),
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
const store = { findClient: vi.fn(), hasAccess: vi.fn() };
vi.mock("@/lib/monsoon/connector/store", () => ({
  findClient: (...a: unknown[]) => store.findClient(...a),
  hasAccess: (...a: unknown[]) => store.hasAccess(...a),
}));
const requireAccount = vi.fn();
vi.mock("@/lib/monsoon/accounts/account", () => ({ requireAccount: (...a: unknown[]) => requireAccount(...a) }));
const panel = vi.fn((_props: object) => null);
vi.mock("@/components/monsoon/ConnectPanel", () => ({ default: (props: object) => panel(props) }));

import ConnectPage from "./page";

const EXPIRED = "This link has expired. Start again from your chat app.";
const session = () =>
  signSession({ customerId: "0b9d2a47-6a3e-4c1f-9d55-2f7a3c1e8b10", personId: "7c3e1f2a-1b2c-4d5e-8f90-a1b2c3d4e5f6", sessionNo: 1 });
const PENDING = { clientId: "c1", redirectUri: "https://claude.ai/api/mcp/auth_callback", state: "s", challenge: "c".repeat(43) };
const render = async () => renderToStaticMarkup(await ConnectPage());

beforeEach(() => {
  vi.stubEnv("MONSOON_CONNECTOR", "on");
  vi.stubEnv("MONSOON_SESSION_SECRET", "x".repeat(32));
  vi.stubEnv("MONSOON_MASTER_KEY", Buffer.alloc(32, 7).toString("base64"));
  vi.stubEnv("MONSOON_ACCOUNTS_DATABASE_URL", "postgresql://u:p@127.0.0.1:1/x");
  jar.clear();
  panel.mockClear();
  store.findClient.mockReset().mockResolvedValue({ id: "c1", name: "Claude", redirectUris: [PENDING.redirectUri] });
  store.hasAccess.mockReset().mockResolvedValue(true);
  requireAccount.mockReset().mockResolvedValue({
    ok: true,
    account: { person: { id: "p1" }, pipelines: [
        { label: "Traxo", connected: true },
        { label: "Not set up", connected: false },
        { label: "Zero One", connected: true },
      ],
    },
  });
});
afterEach(() => vi.unstubAllEnvs());

describe("/monsoon/connect", () => {
  it("answers 404 when the connector is off", async () => {
    vi.stubEnv("MONSOON_CONNECTOR", "off");
    await expect(render()).rejects.toThrow("NOT_FOUND");
  });

  it("says the link has expired without a valid pending request", async () => {
    expect(await render()).toContain(EXPIRED);
    jar.set("monsoon_connect", signPending(PENDING, Date.now() - 601_000));
    expect(await render()).toContain(EXPIRED);
    jar.set("monsoon_connect", signPending(PENDING));
    store.findClient.mockResolvedValue(null);
    expect(await render()).toContain(EXPIRED);
    expect(panel).not.toHaveBeenCalled();
  });

  it("hands the panel the app and, for a signed-in person, their pipelines", async () => {
    const held = signPending(PENDING);
    jar.set("monsoon_connect", held);
    const signed = session();
    jar.set("monsoon_session", signed);
    await render();
    expect(panel).toHaveBeenCalledWith({
      appName: "Claude",
      appHost: "claude.ai",
      signedIn: true,
      pipelines: ["Traxo", "Zero One"],
      allowed: true,
      google: false,
      binding: consentBinding(held, "p1"),
    });
    expect((requireAccount.mock.calls[0][0] as Request).headers.get("cookie")).toBe(`monsoon_session=${signed}`);
    expect(store.hasAccess).toHaveBeenCalledWith("p1");
  });

  it("shows nothing of an account to someone not signed in", async () => {
    jar.set("monsoon_connect", signPending(PENDING));
    jar.set("monsoon_session", session());
    requireAccount.mockResolvedValue({ ok: false, response: new Response(null, { status: 401 }) });
    await render();
    expect(panel).toHaveBeenCalledWith(expect.objectContaining({ signedIn: false, pipelines: [], allowed: false, binding: "" }));
    expect(store.hasAccess).not.toHaveBeenCalled();
  });

  it("fails rather than asking for a sign-in when the accounts database cannot be reached", async () => {
    jar.set("monsoon_connect", signPending(PENDING));
    jar.set("monsoon_session", session());
    requireAccount.mockResolvedValue({ ok: false, response: new Response(null, { status: 502 }) });
    await expect(render()).rejects.toThrow();
    expect(panel).not.toHaveBeenCalled();
  });
});
