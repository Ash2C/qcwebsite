"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { GROUPS, PROCESSES, type ContactGroup, type GroupProcess, type GroupSwitches, type MoveUp } from "@/lib/monsoon/group-names";
import { actOnCrm, dismissMoveUp, fetchGroups, proposeChange, setGroupSwitch, type EstateInfo, type GroupsReply } from "./api";
import { shortDay } from "./ContactsPanel";
import MonsoonLoader from "./MonsoonLoader";
import { card, secondaryButton } from "./styles";
import { useReportBusy } from "./askPage";
import { useWide } from "./useWide";

const LOAD_FAILURE = "Could not load. Check signal.";
const SAVE_FAILURE = "Could not save. Check signal and try again.";
const NOT_READY = "This CRM needs an upgrade before groups can be used.";

const GROUP_LABEL: Record<ContactGroup, string> = { relationship: "Relationships", intel: "Intel", audience: "Audience" };
const PROCESS_LABEL: Record<GroupProcess, string> = {
  contacts: "Contacts",
  nudges: "Nudges",
  ask: "Ask answers",
  email_log: "Email log",
};

const quiet = "px-1 text-[14px] leading-snug text-neutral-600 dark:text-neutral-400";
const bad = "px-1 text-[15px] font-medium text-red-600 dark:text-red-400";
const warn = "px-1 text-[14px] leading-snug text-amber-700 dark:text-ms-marigold";

function Switch({ label, on, disabled, onChange }: { label: string; on: boolean; disabled: boolean; onChange: (next: boolean) => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex min-h-[44px] min-w-[44px] items-center justify-center disabled:opacity-50"
    >
      <span
        aria-hidden="true"
        className={`flex h-6 w-11 items-center rounded-full p-0.5 transition-colors ${on ? "bg-ms-blue dark:bg-ms-marigold" : "bg-neutral-300 dark:bg-white/20"}`}
      >
        <span className={`h-5 w-5 rounded-full bg-white shadow transition-transform dark:bg-ms-night ${on ? "translate-x-5" : ""}`} />
      </span>
    </button>
  );
}

function moveUpDetail(m: MoveUp): string {
  if (m.reason === "meeting") return "meeting";
  if (m.reason === "logged") return "logged contact";
  return `${m.emails} emails, last ${shortDay(m.lastAt)}`;
}

/** The warnings the current switches call for, one line each. */
function warnings(s: GroupSwitches): string[] {
  const out: string[] = [];
  for (const p of PROCESSES) if (!s.relationship[p]) out.push(`This hides your relationships from ${PROCESS_LABEL[p]}.`);
  for (const g of ["intel", "audience"] as const) {
    if (!s[g].email_log) out.push(`Move-up flags for ${g} stop while its emails are not logged.`);
  }
  return out;
}

export default function GroupsPanel({
  estate,
  onBack,
  onUnauthorized,
}: {
  estate: EstateInfo;
  onBack: () => void;
  onUnauthorized: () => void;
}) {
  const wide = useWide();
  const [data, setData] = useState<GroupsReply | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  useReportBusy(writing);
  const alive = useRef(true);
  const writingRef = useRef(false);
  const unauthorizedRef = useRef(onUnauthorized);
  unauthorizedRef.current = onUnauthorized;
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const estateKey = estate.key;
  const load = useCallback(async () => {
    setLoadFailed(false);
    try {
      const res = await fetchGroups(estateKey);
      if (!alive.current) return;
      if (res.status === 401) return unauthorizedRef.current();
      if (res.status === 200 && res.body && "ready" in res.body) setData(res.body);
      else setLoadFailed(true);
    } catch {
      if (alive.current) setLoadFailed(true);
    }
  }, [estateKey]);
  useEffect(() => {
    void load();
  }, [load]);

  // One write at a time; `work` returns an error text, or null when it saved.
  async function write(work: () => Promise<string | null>) {
    if (writingRef.current) return;
    writingRef.current = true;
    setWriting(true);
    setError(null);
    try {
      const failure = await work();
      if (alive.current && failure) setError(failure);
    } catch {
      if (alive.current) setError(SAVE_FAILURE);
    } finally {
      writingRef.current = false;
      if (alive.current) setWriting(false);
    }
  }

  function flip(group: ContactGroup, process: GroupProcess, enabled: boolean) {
    const put = (value: boolean) =>
      setData((d) => (d ? { ...d, switches: { ...d.switches, [group]: { ...d.switches[group], [process]: value } } } : d));
    void write(async () => {
      put(enabled);
      const res = await setGroupSwitch(estateKey, group, process, enabled);
      if (res.status === 401) {
        put(!enabled);
        unauthorizedRef.current();
        return null;
      }
      if (res.status !== 200) {
        put(!enabled);
        return SAVE_FAILURE;
      }
      return null;
    });
  }

  const drop = (memberId: string) =>
    setData((d) => (d ? { ...d, moveUps: d.moveUps.filter((x) => x.memberId !== memberId), moveUpTotal: Math.max(0, d.moveUpTotal - 1) } : d));

  function notNow(m: MoveUp) {
    void write(async () => {
      const res = await dismissMoveUp(estateKey, m.memberId);
      if (res.status === 401) {
        unauthorizedRef.current();
        return null;
      }
      if (res.status !== 200) return SAVE_FAILURE;
      drop(m.memberId);
      return null;
    });
  }

  // The same propose then confirm the profile uses for a priority: one deliberate tap carries it out.
  function makeRelationship(m: MoveUp) {
    void write(async () => {
      const proposed = await proposeChange({ estate: estateKey, kind: "set_group", target: { memberId: m.memberId }, group: "relationship" });
      if (proposed.status === 401) {
        unauthorizedRef.current();
        return null;
      }
      const body = proposed.body;
      if (proposed.status !== 200 || !body || !("ok" in body)) return SAVE_FAILURE;
      if (!body.ok) return body.reason;
      const { proposal, signature } = body.signed;
      const done = await actOnCrm({ estate: estateKey, proposal, signature });
      if (done.status === 401) {
        unauthorizedRef.current();
        return null;
      }
      if (done.status !== 200 || !done.body || !("message" in done.body)) return SAVE_FAILURE;
      if (alive.current) void load();
      return null;
    });
  }

  const ready = data?.ready === true;
  const lines = data && ready ? warnings(data.switches) : [];
  const switchFor = (g: ContactGroup, p: GroupProcess) =>
    data && (
      <Switch
        label={`${GROUP_LABEL[g]}: ${PROCESS_LABEL[p]}`}
        on={data.switches[g][p]}
        disabled={writing}
        onChange={(next) => flip(g, p, next)}
      />
    );

  return (
    <section aria-labelledby="groups-title" className="flex flex-col gap-4">
      <button
        type="button"
        onClick={onBack}
        disabled={writing}
        className="flex min-h-[44px] items-center gap-1.5 self-start px-1 text-[16px] font-medium text-ms-blue disabled:opacity-50 dark:text-ms-marigold"
      >
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M15 5l-7 7 7 7" />
        </svg>
        Back
      </button>
      <h2 id="groups-title" className="px-1 font-display text-[26px] font-normal">
        {`Groups — ${estate.label}`}
      </h2>

      {!data && !loadFailed && (
        <div role="status" className="flex justify-center py-8">
          <MonsoonLoader variant="blink" className="h-10 w-10" />
          <span className="sr-only">Loading…</span>
        </div>
      )}
      {!data && loadFailed && (
        <div className="flex flex-col gap-3">
          <p role="alert" className={bad}>
            {LOAD_FAILURE}
          </p>
          <button type="button" className={secondaryButton} onClick={() => void load()}>
            Retry
          </button>
        </div>
      )}
      {data && !ready && <p className={quiet}>{NOT_READY}</p>}

      {data && ready && (
        <>
          {wide ? (
            <div className={`${card} overflow-x-auto p-2`}>
              <table className="w-full text-left text-[15px]">
                <thead>
                  <tr className="text-[13px] font-semibold text-neutral-600 dark:text-neutral-300">
                    <th scope="col" className="px-3 py-2">
                      Group
                    </th>
                    {PROCESSES.map((p) => (
                      <th key={p} scope="col" className="px-3 py-2 text-center">
                        {PROCESS_LABEL[p]}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {GROUPS.map((g) => (
                    <tr key={g} className="border-t border-black/5 dark:border-white/10">
                      <th scope="row" className="px-3 py-1 font-medium">
                        <span>{GROUP_LABEL[g]}</span> <span className="text-neutral-500 dark:text-neutral-400">{data.counts[g]}</span>
                      </th>
                      {PROCESSES.map((p) => (
                        <td key={p} className="px-3 py-1 text-center">
                          <div className="flex justify-center">{switchFor(g, p)}</div>
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            GROUPS.map((g) => (
              <div key={g} className={`${card} flex flex-col p-4`}>
                <div className="flex items-baseline justify-between">
                  <h3 className="text-[17px] font-semibold">{GROUP_LABEL[g]}</h3>
                  <span className="text-[15px] text-neutral-500 dark:text-neutral-400">{data.counts[g]}</span>
                </div>
                {PROCESSES.map((p) => (
                  <div key={p} className="flex items-center justify-between">
                    <span className="text-[16px]">{PROCESS_LABEL[p]}</span>
                    {switchFor(g, p)}
                  </div>
                ))}
              </div>
            ))
          )}

          {lines.map((l) => (
            <p key={l} className={warn}>
              {l}
            </p>
          ))}
          {error && (
            <p role="alert" className={bad}>
              {error}
            </p>
          )}

          {data.moveUps.length > 0 && (
            <div className="flex flex-col gap-3">
              <h3 className="px-1 text-[15px] font-semibold">
                {`Move up?  ${data.moveUpTotal} contacts in intel or audience are engaging with you`}
              </h3>
              {data.moveUps.map((m) => (
                <div key={m.memberId} className={`${card} flex flex-col gap-2 p-4`}>
                  <div>
                    <p className="text-[17px] font-medium">{m.name}</p>
                    <p className={quiet}>
                      {GROUP_LABEL[m.group]} · {moveUpDetail(m)}
                    </p>
                  </div>
                  <div className="flex gap-2">
                    <button type="button" className={secondaryButton} disabled={writing} onClick={() => makeRelationship(m)}>
                      Make relationship
                    </button>
                    <button type="button" className={secondaryButton} disabled={writing} onClick={() => notNow(m)}>
                      Not now
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  );
}
