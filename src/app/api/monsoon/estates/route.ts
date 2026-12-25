import { NextResponse } from "next/server";
import { CRM_SCHEMA_VERSION, requireAccount } from "@/lib/monsoon/accounts/account";
import { loadClaudeKeyState } from "@/lib/monsoon/accounts/claude-key";
import { isGmailOwner, mailboxFor } from "@/lib/monsoon/gmail/owner";
import { timedRoute } from "@/lib/monsoon/timing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

type Role = { key: string; label: string };
type Reason = "not_connected" | "unreachable" | "needs_update";

async function get(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  // The chip's starting state, asked for alongside the CRMs (the accounts database is the far one).
  // A failed lookup leaves it out; the app then shows no chip state.
  const claudeAsked = loadClaudeKeyState(account).catch(() => null);

  const estates = await Promise.all(
    account.pipelines.map(async (pipeline) => {
      // The Gmail address this CRM's mail is written from, for the one person who has one: the
      // contact page's Email button then opens Gmail with it.
      const mailbox = isGmailOwner(account) ? mailboxFor(pipeline.key)?.address : undefined;
      const base = { key: pipeline.key, label: pipeline.label, defaultRole: pipeline.defaultRole, ...(mailbox ? { mailbox } : {}) };
      const down = (reason: Reason) => ({ ...base, available: false, reason, roles: [] as Role[], todos: false });
      if (!pipeline.connected) return down("not_connected");
      try {
        const { roles, version } = await account.withDb(pipeline.key, async (db) => {
          const r = await db.query("SELECT key, label FROM roles ORDER BY key");
          const v = await db.query("SELECT max(version) AS max FROM schema_migrations");
          return { roles: r.rows as Role[], version: Number(v.rows[0]?.max ?? 0) };
        });
        if (!(version >= CRM_SCHEMA_VERSION)) return down("needs_update");
        return { ...base, available: true, roles, todos: version >= 2 };
      } catch (err) {
        // Name and code only: the message can carry connection details.
        console.error(
          `monsoon: could not list roles for ${pipeline.key}`,
          err instanceof Error ? err.name : "error",
          (err as { code?: string })?.code ?? "",
        );
        return down("unreachable");
      }
    }),
  );

  const claude = await claudeAsked;

  return NextResponse.json({
    estates,
    ...(claude ? { claude: { status: claude.status } } : {}),
    // The id lets the app tell when a different person has signed in on the same phone.
    person: { id: account.person.id, name: account.person.name },
    customer: { name: account.customer.name },
  });
}

export const GET = timedRoute("/api/monsoon/estates", get);
