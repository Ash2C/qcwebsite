// Settings for the connector (the MCP server ChatGPT and Claude add). The chat
// apps' values were read from their official pages on 2026-12-27; the sources are
// in docs/superpowers/specs/2026-12-26-monsoon-connector-design.md.
import { accountsConfigured } from "../auth";

export function connectorOn(): boolean {
  return process.env.MONSOON_CONNECTOR === "on" && accountsConfigured();
}

// From configuration, never from request.url: behind the proxy that is an internal host.
export function ORIGIN(): string {
  return (process.env.MONSOON_CONNECTOR_ORIGIN || "https://quantcloud.com").replace(/\/+$/, "");
}

export function RESOURCE(): string {
  return `${ORIGIN()}/api/mcp`;
}

export const ALLOWED_REDIRECTS: readonly string[] = [
  "https://claude.ai/api/mcp/auth_callback",
  // ChatGPT uses this one only if our sign-in returns `iss` (RFC 9207); otherwise
  // it uses an address that differs per connection, which is refused here.
  "https://chatgpt.com/connector_platform_oauth_redirect",
];

// Desktop tools and the MCP Inspector listen on the person's own machine, on any port.
export function redirectAllowed(uri: string): boolean {
  if (ALLOWED_REDIRECTS.includes(uri)) return true;
  // new URL drops tabs and newlines, so look at the string itself first.
  if (/[\s\u0000-\u001f\u007f-\u009f]/.test(uri)) return false;
  let url: URL;
  try {
    url = new URL(uri);
  } catch {
    return false;
  }
  return (
    url.protocol === "http:" &&
    (url.hostname === "localhost" || url.hostname === "127.0.0.1") &&
    !url.username &&
    !url.password &&
    !uri.includes("#")
  );
}

// Newest first. These open with `initialize`; 2026-07-28 does not and is not served.
export const PROTOCOL_VERSIONS: readonly string[] = ["2025-11-25", "2025-06-18", "2025-03-26"];

export const ACCESS_SECONDS = 3600;
export const CODE_SECONDS = 60;
export const PENDING_SECONDS = 600;
export const PER_MINUTE = 60;
export const PER_DAY = 2000;
