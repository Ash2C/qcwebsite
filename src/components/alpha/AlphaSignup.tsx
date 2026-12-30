"use client";

import { useEffect, useLayoutEffect, useRef, useState } from "react";
import styles from "./AlphaSignup.module.css";
import PhoneView from "./PhoneView";

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// Paused until email and phone verification are built.
const OPEN = false;

type Status = "idle" | "sending" | "done";

// The page is the pipeline, drawn in the dots of the Monsoon view: one dot per contact, marigold for
// a high-priority one. Loose dots fall under the line, then land in stage rows that narrow down the
// page, so the funnel draws itself and the sign-up sits where the rain lands. The stages and counts
// are an illustration, not anyone's pipeline.
// Between two stages a few dots keep falling from the one to the next. A dot in a stage answers a
// pointer or a tap with a made-up name: a person, a company or a to-do.
type Kind = "person" | "company" | "todo";
type Dot = { high: boolean; delay: string; kind: Kind; name: string };
type Stage = { label: string; width: number; dots: Dot[]; falling: Drop[] };
type Drop = { left: string; top: string; high: boolean; duration: string; delay: string };

// Seeded, so the server and the browser draw the same dots.
function seeded(seed: number) {
  let s = seed;
  return () => (s = (s * 16807) % 2147483647) / 2147483647;
}
const rnd = seeded(7);

const RAIN: Drop[] = Array.from({ length: 34 }, () => ({
  left: `${(2 + rnd() * 94).toFixed(1)}%`,
  top: `${Math.round(rnd() * 40)}px`,
  high: rnd() < 0.14,
  duration: `${(2.6 + rnd() * 2.2).toFixed(2)}s`,
  delay: `-${(rnd() * 5).toFixed(2)}s`,
}));

// Label, contacts, high-priority ones among them, widest the row of dots may be.
const SPEC: [string, number, number, number][] = [
  ["New", 60, 6, 720],
  ["Researched", 40, 8, 600],
  ["Contacted", 26, 9, 480],
  ["In conversation", 14, 8, 360],
  ["Meeting", 7, 6, 360],
  ["Won", 3, 3, 360],
];
// Every name here is invented.
const FIRST = ["Maya", "Daniel", "Priya", "Tomas", "Aiko", "Jonas", "Leila", "Marcus", "Ines", "Kofi", "Hannah", "Ravi"];
const LAST = ["Okafor", "Lindqvist", "Mehta", "Alvarez", "Tanaka", "Brandt", "Haddad", "Whitfield", "Moreau", "Mensah", "Fischer", "Kapoor"];
const COMPANY = ["Northfield Logistics", "Harbour and Pine", "Calder Robotics", "Lumen Foods", "Tessel Health", "Ostrava Capital", "Brightwater Energy", "Kestrel Aviation", "Marlow Textiles", "Juniper Labs", "Atlas Freight", "Sable Street Partners"];
// What there is to do at each stage; F is a first name, C a company.
const TODO: string[][] = [
  ["Research C", "Find the right person at C"],
  ["Write a first note to F", "Ask for an introduction to F"],
  ["Follow up with F", "Send F the one-pager"],
  ["Answer F's questions", "Set up a call with C"],
  ["Prepare for the C meeting", "Send notes to F"],
  ["Send the agreement to C", "Thank F"],
];
// How many dots are falling out of each stage into the next at a time.
const FALLING = [9, 7, 5, 3, 2, 0];
const names = seeded(41);
const pick = <T,>(list: T[]) => list[Math.floor(names() * list.length)];

function madeUp(stage: number): { kind: Kind; name: string } {
  const first = pick(FIRST);
  const company = pick(COMPANY);
  const roll = names();
  if (roll < 0.4) return { kind: "person", name: `${first} ${pick(LAST)} · ${company}` };
  if (roll < 0.7) return { kind: "company", name: company };
  return { kind: "todo", name: `To do · ${pick(TODO[stage]).replace("F", first).replace("C", company)}` };
}

/** `count` places of which `high` are high priority, spread through the stage and not bunched at its start. */
function scattered(count: number, high: number): boolean[] {
  const places = Array.from({ length: count }, (_, i) => i < high);
  for (let i = count - 1; i > 0; i--) {
    const j = Math.floor(rnd() * (i + 1));
    [places[i], places[j]] = [places[j], places[i]];
  }
  return places;
}

const STAGES: Stage[] = SPEC.map(([label, count, high, width], stage) => ({
  label,
  width,
  dots: scattered(count, high).map((isHigh) => ({ high: isHigh, delay: `${(rnd() * 0.9).toFixed(2)}s`, ...madeUp(stage) })),
  falling: Array.from({ length: FALLING[stage] }, () => ({
    left: `${(4 + rnd() * 90).toFixed(1)}%`,
    top: "0px",
    high: rnd() < (stage + 1) / SPEC.length,
    duration: `${(1.5 + rnd() * 1.1).toFixed(2)}s`,
    delay: `-${(rnd() * 3).toFixed(2)}s`,
  })),
}));

/** The stages that have come on screen: their dots drop in then. Without an observer, all of them. */
function useLanded(refs: React.RefObject<(HTMLElement | null)[]>, count: number) {
  const [landed, setLanded] = useState<boolean[]>(() => Array<boolean>(count).fill(false));
  useEffect(() => {
    if (typeof IntersectionObserver === "undefined") {
      setLanded(Array<boolean>(count).fill(true));
      return;
    }
    const rows = refs.current ?? [];
    const observer = new IntersectionObserver(
      (entries) => {
        const seen = entries.filter((e) => e.isIntersecting).map((e) => rows.indexOf(e.target as HTMLElement));
        if (seen.length === 0) return;
        for (const e of entries) if (e.isIntersecting) observer.unobserve(e.target);
        setLanded((prev) => prev.map((was, i) => was || seen.includes(i)));
      },
      { rootMargin: "0px 0px -12% 0px" },
    );
    for (const row of rows) if (row) observer.observe(row);
    return () => observer.disconnect();
  }, [refs, count]);
  return landed;
}

/** A name comes up by itself this often, and stays this long. */
const NAME_EVERY = 1400;
const NAME_STAYS = 2400;

/** A dot's name, just under it, moved sideways as far as it takes to stay on the page. */
function Name({ text }: { text: string }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [nudge, setNudge] = useState(0);
  useLayoutEffect(() => {
    const name = ref.current;
    const dot = name?.parentElement?.getBoundingClientRect();
    const width = name?.getBoundingClientRect().width ?? 0;
    if (!dot || width === 0) return;
    const left = dot.left + dot.width / 2 - width / 2;
    const most = document.documentElement.clientWidth - 8 - width;
    setNudge(Math.max(8, Math.min(left, most)) - left);
  }, []);
  return (
    <span ref={ref} data-name className={styles.name} style={{ marginLeft: nudge }}>
      {text}
    </span>
  );
}

export default function AlphaSignup({
  fontClass = "",
  google = false,
  signups = false,
}: {
  fontClass?: string;
  /** Sign in with Google is on: the button stands in for the paused email form. */
  google?: boolean;
  /** New requests can be taken and approved: only then does the page invite a request. */
  signups?: boolean;
}) {
  const [email, setEmail] = useState("");
  const [website, setWebsite] = useState("");
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState<string | null>(null);
  const rowRefs = useRef<(HTMLElement | null)[]>([]);
  const landed = useLanded(rowRefs, STAGES.length);
  // The dot the visitor has picked, as "stage-dot". While none is, a name shows by itself here and
  // there for a moment, on stages that are on screen, so it is plain that every dot is somebody or
  // something and that pointing at one names it.
  const [picked, setPicked] = useState<string | null>(null);
  const [shown, setShown] = useState<string[]>([]);
  const shownRef = useRef<string[]>([]);
  const landedRef = useRef(landed);
  landedRef.current = landed;
  useEffect(() => {
    const show = (next: string[]) => {
      shownRef.current = next;
      setShown(next);
    };
    show([]);
    if (picked !== null) return;
    const hides = new Set<number>();
    const tick = window.setInterval(() => {
      const free = STAGES.map((_, i) => i).filter((i) => {
        const row = rowRefs.current[i]?.getBoundingClientRect();
        const taken = shownRef.current.some((k) => k.startsWith(`${i}-`));
        return landedRef.current[i] && !taken && row !== undefined && row.bottom >= 0 && row.top <= window.innerHeight;
      });
      if (free.length === 0) return;
      const stage = free[Math.floor(Math.random() * free.length)];
      const key = `${stage}-${Math.floor(Math.random() * STAGES[stage].dots.length)}`;
      show([...shownRef.current, key]);
      const hide = window.setTimeout(() => {
        hides.delete(hide);
        show(shownRef.current.filter((k) => k !== key));
      }, NAME_STAYS);
      hides.add(hide);
    }, NAME_EVERY);
    return () => {
      window.clearInterval(tick);
      hides.forEach((h) => window.clearTimeout(h));
    };
  }, [picked]);
  const named = picked !== null ? [picked] : shown;

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!OPEN || status === "sending") return;
    const value = email.trim();
    if (!EMAIL_RE.test(value)) {
      setError("Enter an email we can send your invite to.");
      return;
    }
    setError(null);
    setStatus("sending");
    try {
      const res = await fetch("/api/monsoon/alpha", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email: value, website }),
      });
      if (res.ok) {
        setStatus("done");
        return;
      }
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null;
      setError(typeof body?.error === "string" ? body.error : "Could not save your email. Try again in a moment.");
    } catch {
      setError("Could not reach us. Check your connection and try again.");
    }
    setStatus("idle");
  }

  return (
    <div className={`${styles.page} ${fontClass}`}>
      <header className={styles.top}>
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img className={styles.logo} src="/monsoon/brand/monsoon-logo-marigold-on-dark.svg" alt="Monsoon" width={160} height={34} />
        <a className={styles.signin} href="/monsoon">
          Sign in
        </a>
      </header>
      <main className={styles.main}>
        <section className={styles.hero}>
          <h1 className={styles.line}>Make it rain.</h1>
          <PhoneView />
        </section>
        <div className={styles.rain} aria-hidden="true" data-rain>
          {RAIN.map((d, i) => (
            <span
              key={i}
              className={`${styles.drop} ${d.high ? styles.high : ""}`}
              style={{ left: d.left, top: d.top, animationDuration: d.duration, animationDelay: d.delay }}
            />
          ))}
        </div>
        <section className={styles.stages} aria-label="A pipeline, stage by stage">
          {STAGES.map((s, i) => (
            <div key={s.label} className={styles.step}>
            <div
              ref={(el) => {
                rowRefs.current[i] = el;
              }}
              data-stage={s.label}
              className={`${styles.stage} ${landed[i] ? styles.landed : ""}`}
              style={{ maxWidth: s.width }}
            >
              <p className={styles.stageName}>
                <span>{s.label}</span>
                <span className={styles.count}>{s.dots.length}</span>
              </p>
              <div className={styles.dots} aria-hidden="true">
                {s.dots.map((d, j) => (
                  <span
                    key={j}
                    data-dot
                    data-kind={d.kind}
                    className={`${styles.dot} ${named.includes(`${i}-${j}`) ? styles.picked : ""}`}
                    style={{ animationDelay: d.delay }}
                    onPointerEnter={(e) => e.pointerType === "mouse" && setPicked(`${i}-${j}`)}
                    onPointerLeave={(e) => e.pointerType === "mouse" && setPicked(null)}
                    // A mouse shows the name by pointing; a finger by a tap, and a second tap puts it away.
                    onPointerDown={(e) => e.pointerType !== "mouse" && setPicked(picked === `${i}-${j}` ? null : `${i}-${j}`)}
                  >
                    {i === STAGES.length - 1 ? <span className={styles.ring} style={{ animationDelay: `${(1 + j * 0.5).toFixed(1)}s` }} /> : null}
                    <span {...(d.high ? { "data-high": "" } : {})} className={`${styles.fill} ${d.high ? styles.high : ""}`} />
                    {named.includes(`${i}-${j}`) ? <Name text={d.name} /> : null}
                  </span>
                ))}
              </div>
            </div>
            {s.falling.length > 0 ? (
              <div className={styles.fall} aria-hidden="true" data-falling style={{ maxWidth: s.width }}>
                {s.falling.map((d, j) => (
                  <span
                    key={j}
                    className={`${styles.drop} ${d.high ? styles.high : ""}`}
                    style={{ left: d.left, animationDuration: d.duration, animationDelay: d.delay }}
                  />
                ))}
              </div>
            ) : null}
            </div>
          ))}
        </section>
        <section className={styles.col}>
          {google ? (
            <div className={styles.form}>
              <a className={styles.google} href="/api/monsoon/google/start">
                Sign in with Google
              </a>
              {signups && <p className={styles.note}>Sign in with Google to request access.</p>}
            </div>
          ) : status === "done" ? (
            <p className={styles.done} role="status">
              You&apos;re on the list.
            </p>
          ) : (
            <form className={styles.form} onSubmit={submit} noValidate>
              <div className={styles.row}>
                <label htmlFor="alpha-email" className={styles.srOnly}>
                  Email
                </label>
                <input
                  id="alpha-email"
                  className={styles.input}
                  type="email"
                  name="email"
                  autoComplete="email"
                  inputMode="email"
                  placeholder="Your email"
                  maxLength={254}
                  disabled={!OPEN}
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
                <button className={styles.button} type="submit" disabled={!OPEN || status === "sending"}>
                  {!OPEN ? "Opening soon" : status === "sending" ? "Sending..." : "Request access"}
                </button>
              </div>
              <div className={styles.honeypot} aria-hidden="true">
                <label htmlFor="alpha-website">Website</label>
                <input
                  id="alpha-website"
                  name="website"
                  tabIndex={-1}
                  autoComplete="off"
                  value={website}
                  onChange={(e) => setWebsite(e.target.value)}
                />
              </div>
              <p className={`${styles.msg} ${error ? styles.err : ""}`} aria-live="polite">
                {error ?? ""}
              </p>
            </form>
          )}
          <p className={styles.sub}>Private alpha</p>
        </section>
      </main>
      <footer className={styles.foot}>
        <a href="/privacy">Privacy Policy</a>
        <a href="/terms">Terms of Service</a>
      </footer>
    </div>
  );
}
