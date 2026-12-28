// Protected resource metadata (RFC 9728): tells a chat app which sign-in guards /api/mcp.
import { connectorOn, ORIGIN, RESOURCE } from "@/lib/monsoon/connector/config";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  if (!connectorOn()) return new Response(null, { status: 404 });
  return Response.json({
    resource: RESOURCE(),
    authorization_servers: [ORIGIN()],
    bearer_methods_supported: ["header"],
  });
}
