// One-off local Google consent for the admin `gmail connect` command. A loopback server on 127.0.0.1
// receives the redirect; the operator opens the printed URL themselves. Never logs the code or tokens.
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { GMAIL_SCOPES, GMAIL_TOKEN_URL, type GmailMailbox } from "../../src/lib/monsoon/gmail/owner";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const CONSENT_TIMEOUT_MS = 5 * 60_000;

export function newPkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  return { verifier, challenge: createHash("sha256").update(verifier).digest("base64url") };
}

export function buildConsentUrl(p: {
  clientId: string;
  redirectUri: string;
  loginHint: string;
  state: string;
  codeChallenge: string;
  scopes?: readonly string[];
}): string {
  const q = new URLSearchParams({
    client_id: p.clientId,
    redirect_uri: p.redirectUri,
    response_type: "code",
    scope: (p.scopes ?? GMAIL_SCOPES).join(" "),
    access_type: "offline",
    prompt: "consent",
    login_hint: p.loginHint,
    state: p.state,
    code_challenge: p.codeChallenge,
    code_challenge_method: "S256",
  });
  return `${AUTH_URL}?${q.toString()}`;
}

/** Validates the redirect's query: the state must match exactly and a code must be present. */
export function checkCallback(params: URLSearchParams, expectedState: string): { code: string } | { error: string } {
  const got = Buffer.from(params.get("state") ?? "");
  const want = Buffer.from(expectedState);
  if (got.length !== want.length || !timingSafeEqual(got, want)) return { error: "state mismatch" };
  if (params.get("error")) return { error: "consent was refused" };
  const code = params.get("code");
  return code ? { code } : { error: "no code returned" };
}

async function exchange(
  code: string,
  verifier: string,
  redirectUri: string,
  client: { id: string; secret: string },
  fetchFn: typeof fetch,
): Promise<{ refreshToken: string; accessToken: string }> {
  const res = await fetchFn(GMAIL_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: client.id,
      client_secret: client.secret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: verifier,
    }).toString(),
    signal: AbortSignal.timeout(15_000),
  });
  if (!res.ok) throw new Error(`token exchange failed (status ${res.status})`);
  const body = (await res.json()) as { refresh_token?: unknown; access_token?: unknown };
  if (typeof body.refresh_token !== "string" || !body.refresh_token || typeof body.access_token !== "string" || !body.access_token) {
    throw new Error("Google returned no refresh token");
  }
  return { refreshToken: body.refresh_token, accessToken: body.access_token };
}

export async function gmailConsent(
  mailbox: GmailMailbox,
  client: { id: string; secret: string },
  io: { print?: (line: string) => void; fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<{ refreshToken: string; accessToken: string }> {
  const print = io.print ?? ((l: string) => console.log(l));
  const fetchFn = io.fetchFn ?? fetch;
  const state = randomBytes(24).toString("base64url");
  const { verifier, challenge } = newPkce();

  return new Promise((resolve, reject) => {
    let done = false;
    let used = false;
    const server = createServer();
    const finish = (fn: () => void) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      server.close();
      server.closeAllConnections();
      fn();
    };
    const timer = setTimeout(() => finish(() => reject(new Error("consent timed out"))), io.timeoutMs ?? CONSENT_TIMEOUT_MS);

    server.on("request", (req, res) => {
      const url = new URL(req.url ?? "/", "http://127.0.0.1");
      if (url.pathname !== "/callback") {
        res.writeHead(404).end();
        return;
      }
      const result = checkCallback(url.searchParams, state);
      res.writeHead("error" in result ? 400 : 200, { "Content-Type": "text/plain" });
      res.end("error" in result ? "Not connected. You can close this tab." : "Connected. You can close this tab.");
      if ("error" in result) {
        // A stray or forged request must not end the flow; only a real refusal does.
        if (result.error === "consent was refused") finish(() => reject(new Error(result.error)));
        return;
      }
      if (used) return;
      used = true;
      const redirectUri = `http://127.0.0.1:${(server.address() as AddressInfo).port}/callback`;
      exchange(result.code, verifier, redirectUri, client, fetchFn).then(
        (t) => finish(() => resolve(t)),
        (e) => finish(() => reject(e)),
      );
    });

    server.on("error", (e) => finish(() => reject(e)));
    server.listen(0, "127.0.0.1", () => {
      const port = (server.address() as AddressInfo).port;
      const redirectUri = `http://127.0.0.1:${port}/callback`;
      print(`Open this address in your browser to connect ${mailbox.address}:`);
      print(buildConsentUrl({ clientId: client.id, redirectUri, loginHint: mailbox.address, state, codeChallenge: challenge }));
    });
  });
}
