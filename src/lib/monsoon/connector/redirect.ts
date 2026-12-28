// The address that sends a person back to the chat app with an answer: the app's own redirect
// address (its query kept), the answer, the app's `state` and our `iss` (RFC 9207).
import { ORIGIN } from "./config";

export function backToApp(redirectUri: string, answer: { code: string } | { error: string }, state: string | null): string {
  const url = new URL(redirectUri);
  for (const [key, value] of Object.entries(answer)) url.searchParams.set(key, value);
  if (state !== null) url.searchParams.set("state", state);
  url.searchParams.set("iss", ORIGIN());
  return url.toString();
}
