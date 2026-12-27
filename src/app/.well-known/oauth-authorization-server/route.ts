// Authorization server metadata (RFC 8414): where a chat app registers, signs in and gets tokens.
import { connectorOn, ORIGIN } from "@/lib/monsoon/connector/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!connectorOn()) return new Response(null, { status: 404 });
  const base = `${ORIGIN()}/api/monsoon/connector`;
  return Response.json({
    issuer: ORIGIN(),
    authorization_endpoint: `${base}/authorize`,
    token_endpoint: `${base}/token`,
    registration_endpoint: `${base}/register`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    // The consent step returns `iss` (RFC 9207); ChatGPT needs to be told.
    authorization_response_iss_parameter_supported: true,
  });
}
