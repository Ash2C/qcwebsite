"use client";

// The body of the consent page: sign in first, then allow or cancel.
import { useRouter } from "next/navigation";
import { useState } from "react";
import { signIn } from "./api";
import { card, fieldInput, fieldLabel, primaryButton, primaryLink, secondaryButton } from "./styles";

type Props = {
  appName: string;
  appHost: string;
  signedIn: boolean;
  pipelines: string[];
  allowed: boolean;
  google: boolean;
  /** Says which request and person this page was drawn for; sent back with the answer. */
  binding: string;
};

const text = "text-[17px] font-medium text-neutral-800 dark:text-neutral-200";

export default function ConnectPanel({ appName, appHost, signedIn, pipelines, allowed, google, binding }: Props) {
  if (!signedIn) return <SignIn google={google} />;
  if (!allowed) return <p className={text}>The connector is not switched on for your account yet.</p>;
  return <Consent appName={appName} appHost={appHost} pipelines={pipelines} binding={binding} />;
}

function Consent({ appName, appHost, pipelines, binding }: Pick<Props, "appName" | "appHost" | "pipelines" | "binding">) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);

  async function answer(decision: "allow" | "deny") {
    setBusy(true);
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const res = await fetch("/api/monsoon/connector/approve", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(decision === "allow" ? { decision, binding, timeZone } : { decision, binding }),
      });
      if (res.ok) {
        const body = (await res.json()) as { redirect: string };
        // The buttons stay off while the browser leaves.
        window.location.assign(body.redirect);
        return;
      }
      // Expired, signed out, switched off or replaced in another tab: the server shows what is so now.
      router.refresh();
    } catch {
      // No answer: the buttons come back for another try.
    }
    setBusy(false);
  }

  return (
    <div className="flex flex-col gap-3">
      <h2 className="break-words font-display text-[26px] text-neutral-900 dark:text-white">Connect {appName} to Monsoon?</h2>
      <p className={`break-words ${text}`}>{appName} will be able to read your contacts, notes and to-dos in:</p>
      <p className="break-words text-[17px] font-semibold text-neutral-900 dark:text-white">{pipelines.join(" · ")}</p>
      <p className={text}>It cannot change anything.</p>
      <p className={`break-words ${text}`}>What it reads is sent to {appName}.</p>
      <p className="break-all text-[14px] text-neutral-600 dark:text-neutral-400">{appHost}</p>
      <button type="button" disabled={busy} className={primaryButton} onClick={() => void answer("allow")}>
        Connect
      </button>
      <button type="button" disabled={busy} className={secondaryButton} onClick={() => void answer("deny")}>
        Cancel
      </button>
    </div>
  );
}

function SignIn({ google }: { google: boolean }) {
  const router = useRouter();
  const [code, setCode] = useState("");
  const [passcode, setPasscode] = useState("");
  const [signingIn, setSigningIn] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function onSubmit(event: React.FormEvent) {
    event.preventDefault();
    const cleanCode = code.trim().toLowerCase();
    if (signingIn || !cleanCode || !passcode) return;
    setSigningIn(true);
    setError(null);
    try {
      const res = await signIn(cleanCode, passcode);
      if (res.status === 200) {
        setPasscode("");
        router.refresh();
      } else {
        setError((res.body as { error?: string }).error ?? "Wrong company code or passcode.");
      }
    } catch {
      setError("Could not sign in. Check signal and try again.");
    }
    setSigningIn(false);
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-5">
      {google && (
        // A real link: the browser itself goes to the server, which sends it on to Google.
        <a href="/api/monsoon/google/start?connect=1" className={primaryLink}>
          Sign in with Google
        </a>
      )}
      <div className={card}>
        <label htmlFor="company-code" className={fieldLabel}>
          Company code
        </label>
        <input
          id="company-code"
          type="text"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          autoComplete="organization"
          value={code}
          onChange={(e) => setCode(e.target.value)}
          className={fieldInput}
        />
        <label htmlFor="passcode" className={fieldLabel}>
          Passcode
        </label>
        <input
          id="passcode"
          type="password"
          autoComplete="current-password"
          value={passcode}
          onChange={(e) => setPasscode(e.target.value)}
          className={fieldInput}
        />
      </div>
      {error && (
        <p role="alert" className="text-[15px] font-medium text-red-600 dark:text-red-400">
          {error}
        </p>
      )}
      <button type="submit" disabled={signingIn || !code.trim() || !passcode} className={primaryButton}>
        {signingIn ? "Unlocking…" : "Unlock"}
      </button>
    </form>
  );
}
