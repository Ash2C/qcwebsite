import { describe, expect, it, vi } from "vitest";
import { ConsentError, gmailConsent } from "./gmail-oauth";

const MAILBOX = { pipelineKey: "zeroone", address: "vincent@01.co", internalDomains: ["01.co"] };
const CLIENT = { id: "cid", secret: "csecret" };

/** Starts the consent, then plays the browser: hits the loopback redirect with the given query. */
async function drive(fetchFn: typeof fetch, query: (state: string) => string) {
  const lines: string[] = [];
  let gotUrl: (u: string) => void = () => undefined;
  const urlSeen = new Promise<string>((r) => (gotUrl = r));
  const result = gmailConsent(MAILBOX, CLIENT, { print: (l) => { lines.push(l); if (l.startsWith("https://")) gotUrl(l); }, fetchFn });
  result.catch(() => undefined); // handled here; each test asserts on the original promise
  const consent = new URL(await urlSeen);
  const redirect = consent.searchParams.get("redirect_uri")!;
  const state = consent.searchParams.get("state")!;
  const page = await fetch(`${redirect}?${query(state)}`);
  return { result, lines, page: await page.text(), consent };
}

describe("gmailConsent exchange", () => {
  it("posts the code with redirect error, a timeout signal, PKCE verifier and matching redirect_uri; returns the refresh token", async () => {
    const fetchFn = vi.fn(async () => Response.json({ refresh_token: "rt-1", access_token: "at-1" })) as unknown as typeof fetch;
    const { result, page, consent } = await drive(fetchFn, (s) => `state=${s}&code=the-code`);
    await expect(result).resolves.toEqual({ refreshToken: "rt-1" });
    expect(page).toBe("Received. Return to the terminal.");
    const [url, init] = (fetchFn as unknown as { mock: { calls: [string, RequestInit][] } }).mock.calls[0];
    expect(url).toBe("https://oauth2.googleapis.com/token");
    expect(init.redirect).toBe("error");
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const body = new URLSearchParams(init.body as string);
    expect(body.get("code")).toBe("the-code");
    expect(body.get("redirect_uri")).toBe(consent.searchParams.get("redirect_uri"));
    expect(body.get("code_verifier")).toBeTruthy();
  });

  it("fails with a safe message when the exchange errors, and never leaks the code or secret", async () => {
    const fetchFn = vi.fn(async () => new Response("{}", { status: 400 })) as unknown as typeof fetch;
    const { result, lines } = await drive(fetchFn, (s) => `state=${s}&code=the-code`);
    await expect(result).rejects.toThrow(new ConsentError("token exchange failed (status 400)"));
    expect(lines.join("\n")).not.toMatch(/the-code|csecret/);
  });

  it("a refused redirect surfaces as a safe error, not the raw one", async () => {
    const fetchFn = vi.fn(async () => { throw new TypeError("redirect mode is set to error: https://x/?code=the-code"); }) as unknown as typeof fetch;
    const { result } = await drive(fetchFn, (s) => `state=${s}&code=the-code`);
    const err = await result.catch((e) => e);
    expect(err).toBeInstanceOf(ConsentError);
    expect(err.message).not.toContain("the-code");
  });

  it("a user refusal ends the flow with a safe message", async () => {
    const fetchFn = vi.fn() as unknown as typeof fetch;
    const { result } = await drive(fetchFn, (s) => `state=${s}&error=access_denied`);
    await expect(result).rejects.toThrow("consent was refused");
    expect(fetchFn).not.toHaveBeenCalled();
  });
});
