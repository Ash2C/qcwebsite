import { createHash } from "node:crypto";
import type { Client } from "pg";
import { counted } from "./timing";

// Keeps a request's CRM connection open for the next request on the same warm server.
//
// Monsoon's server and the CRMs it reads sit on different continents, so opening a connection (TCP,
// TLS, Postgres sign-in) costs several slow round trips each time. A connection that finished cleanly
// is kept idle for a short while and handed to the next call for the same CRM; anything doubtful is
// closed instead:
//   - a call that threw closes its connection (it may have left a transaction open);
//   - a connection that reported an error, or sat idle past MAX_IDLE_MS, is closed, never reused;
//   - one idle for more than PING_AFTER_MS is checked with SELECT 1 first (the server may have been
//     frozen between requests and the socket gone), and replaced by a fresh one if the check fails.
// Idle connections are held under a hash of the connection details, never the details themselves,
// and their passwords are dropped from the client once signed in.

// Long enough to cover a pause between two looks at the app; the check below catches a dead socket.
export const MAX_IDLE_MS = 240_000;
export const PING_AFTER_MS = 5_000;
/** Idle connections kept per CRM; extra ones are closed. */
export const MAX_IDLE_PER_KEY = 2;

type Idle = { client: Client; since: number };

export type PoolDeps = {
  connect(): Promise<Client>;
  now(): number;
};

const idle = new Map<string, Idle[]>();
const broken = new WeakSet<Client>();

export function poolKey(parts: string[]): string {
  return createHash("sha256").update(parts.join("\u0000")).digest("hex");
}

function close(client: Client): void {
  client.end().catch(() => {
    // Closing a dead connection can fail; nothing to do.
  });
}

/** Marks a client unusable on any error, and keeps an error on an idle socket from crashing the server. */
function watch(client: Client): Client {
  client.on("error", () => {
    broken.add(client);
  });
  // Signed in: the password is not needed again (a pg Client never reconnects).
  const c = client as unknown as { password?: unknown; connectionParameters?: { password?: unknown } };
  c.password = undefined;
  if (c.connectionParameters) c.connectionParameters.password = undefined;
  return client;
}

async function checkout(key: string, deps: PoolDeps): Promise<Client> {
  const list = idle.get(key) ?? [];
  while (list.length > 0) {
    const { client, since } = list.pop()!;
    const age = deps.now() - since;
    if (broken.has(client) || age > MAX_IDLE_MS) {
      counted(broken.has(client) ? "conn-broken" : "conn-expired");
      close(client);
      continue;
    }
    if (age > PING_AFTER_MS) {
      try {
        await client.query("SELECT 1");
      } catch {
        counted("conn-dead");
        close(client);
        continue;
      }
      if (broken.has(client)) {
        counted("conn-dead");
        close(client);
        continue;
      }
    }
    counted("conn-reused");
    return client;
  }
  return watch(await deps.connect());
}

function checkin(key: string, client: Client, deps: PoolDeps): void {
  if (broken.has(client)) return close(client);
  const list = idle.get(key) ?? [];
  if (list.length >= MAX_IDLE_PER_KEY) return close(client);
  list.push({ client, since: deps.now() });
  idle.set(key, list);
}

/** Runs fn on a connection for `key`, reusing an idle one when it is safe to. */
export async function withReusedConnection<T>(key: string, deps: PoolDeps, fn: (db: Client) => Promise<T>): Promise<T> {
  const client = await checkout(key, deps);
  let ok = false;
  try {
    const out = await fn(client);
    ok = true;
    return out;
  } finally {
    if (ok) checkin(key, client, deps);
    else close(client);
  }
}

/** Closes every idle connection (tests, and anything that must not leave sockets open). */
export function closeIdleConnections(): void {
  for (const list of idle.values()) for (const { client } of list) close(client);
  idle.clear();
}
