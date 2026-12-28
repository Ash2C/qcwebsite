// The consent page: what a chat app asked for, held in the pending cookie that authorize set, and
// the person who would grant it. The app's name is its own claim, so it is shown as plain text next
// to the host the answer goes to.
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound } from "next/navigation";
import ConnectPanel from "@/components/monsoon/ConnectPanel";
import MonsoonLogo from "@/components/monsoon/MonsoonLogo";
import { requireAccount, type Account } from "@/lib/monsoon/accounts/account";
import { SESSION_COOKIE } from "@/lib/monsoon/auth";
import { connectorOn } from "@/lib/monsoon/connector/config";
import { PENDING_COOKIE, consentBinding, verifyPending } from "@/lib/monsoon/connector/oauth";
import { findClient, hasAccess } from "@/lib/monsoon/connector/store";
import { googleConfigured } from "@/lib/monsoon/google";

export const dynamic = "force-dynamic";
export const metadata: Metadata = { title: "Monsoon", robots: { index: false, follow: false } };

const shell =
  "mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-5 px-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-[max(1.5rem,env(safe-area-inset-top))]";

/** The signed-in person's account, by the same check every API route makes; null when signed out. */
async function signedInAccount(session: string | undefined): Promise<Account | null> {
  if (!session) return null;
  const auth = await requireAccount(
    new Request("http://internal/monsoon/connect", { headers: { cookie: `${SESSION_COOKIE}=${session}` } }),
  );
  if (auth.ok) return auth.account;
  if (auth.response.status === 401) return null;
  // Not a matter of signing in again.
  throw new Error("Could not load the account");
}

export default async function ConnectPage() {
  if (!connectorOn()) notFound();

  const jar = await cookies();
  const held = jar.get(PENDING_COOKIE)?.value;
  const pending = verifyPending(held);
  const client = pending ? await findClient(pending.clientId) : null;
  if (!held || !pending || !client) {
    return (
      <main className={shell}>
        <MonsoonLogo className="h-10" />
        <p role="status" className="text-[17px] font-medium text-neutral-800 dark:text-neutral-200">
          This link has expired. Start again from your chat app.
        </p>
      </main>
    );
  }

  const account = await signedInAccount(jar.get(SESSION_COOKIE)?.value);
  return (
    <main className={shell}>
      <MonsoonLogo className="h-10" />
      <ConnectPanel
        appName={client.name}
        appHost={new URL(pending.redirectUri).host}
        signedIn={account !== null}
        // Only the connected ones, as the tools read no other.
        pipelines={account ? account.pipelines.filter((p) => p.connected).map((p) => p.label) : []}
        allowed={account ? await hasAccess(account.person.id) : false}
        google={googleConfigured()}
        binding={account ? consentBinding(held, account.person.id) : ""}
      />
    </main>
  );
}
