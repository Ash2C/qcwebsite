import { NextResponse } from "next/server";
import { requireAccount } from "@/lib/monsoon/accounts/account";
import { readOnly } from "@/lib/monsoon/ask/queries";
import { recentContacts, searchContacts } from "@/lib/monsoon/contacts";
import { listExplore } from "@/lib/monsoon/explore";
import { GROUPS, type ContactGroup } from "@/lib/monsoon/group-names";
import { groupsOn, groupsReady, readSwitches } from "@/lib/monsoon/groups";
import { listBoard, listImported, listImports, listMembers, listStages, sortHits, withWork, SORTS, type Sort } from "@/lib/monsoon/sift";
import { resolveToday } from "@/lib/monsoon/today";
import { timedRoute } from "@/lib/monsoon/timing";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 30;

const MIN_QUERY = 2;
const MAX_QUERY = 100;
const MAX_LABEL = 80;
const MAX_STAGE = 60;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The Contacts list. `q` (2+ characters) searches; without it the pipeline is listed. `high=1`
 * keeps only high-priority members and `sort` orders the rows (`recent`, `next`, `last`, `stage`).
 * `flip=1` runs the `next`, `last` or `stage` order the other way, and `stage=<key>` keeps only
 * the contacts in that stage. Every row carries `work`: its priority, next action and last action
 * (null off the pipeline).
 *
 * The filters' choices: `imports=1` answers `{ imports, stages }` instead: the bulk imports with
 * their label and count, newest first, and the pipeline's stages in order. `import=<label>` lists the contacts that came in with that import
 * (`high`, `sort`, `flip` and `stage` apply; `q` does not).
 *
 * `board=1` answers `{ board }` instead: the Monsoon view, every stage in pipeline order with its count and a dot
 * for each contact (capped a stage). `since` (the `asOf` of an earlier answer) marks the dots added or moved after it as fresh. Only `group` and `role` (one role's contacts only) apply to it besides; it shows the groups the plain list would.
 *
 * `explore=1` answers `{ explore }` instead: every member of the groups the plain list would show (or of
 * the `group` asked for), in short, for the desktop list to count and filter; `import` keeps one import's. With `member=<id>` it is that
 * member only, whatever its group.
 *
 * `group` is `default` (or missing), `all` or a group name. By default a list shows the groups switched
 * on for Contacts (all of them, with `allShown: true`, when none is); a search or an import list shows every group
 * unless a group or `all` was asked for. `groupFilter` answers which groups were kept (null: none filtered, and
 * always null on a CRM below schema version 3, where `group` has no effect).
 */
async function get(request: Request) {
  const auth = await requireAccount(request);
  if (!auth.ok) return auth.response;
  const { account } = auth;

  const params = new URL(request.url).searchParams;
  const estate = account.pipeline(params.get("estate"));
  if (!estate) return NextResponse.json({ error: "Unknown estate" }, { status: 400 });
  const q = (params.get("q") ?? "").trim().slice(0, MAX_QUERY);
  const high = params.get("high") === "1";
  const asked = params.get("sort");
  const sort: Sort = (SORTS as readonly string[]).includes(asked ?? "") ? (asked as Sort) : "recent";
  // Only what was asked is passed on: recent has one direction, and a blank stage is no stage.
  const flip = params.get("flip") === "1" && sort !== "recent";
  const stage = (params.get("stage") ?? "").trim().slice(0, MAX_STAGE);
  const sift = { high, sort, ...(flip ? { flip } : {}), ...(stage !== "" ? { stage } : {}) };
  const today = resolveToday(params.get("today"), Date.now());
  const imports = params.get("imports") === "1";
  const label = (params.get("import") ?? "").trim().slice(0, MAX_LABEL).trim();
  const askedGroup = (params.get("group") ?? "").trim().toLowerCase();
  const named = GROUPS.find((g) => g === askedGroup);
  const board = params.get("board") === "1";
  const explore = params.get("explore") === "1";
  const memberId = params.get("member");
  if (explore && memberId !== null && !UUID_RE.test(memberId)) return NextResponse.json({ error: "Unknown contact" }, { status: 400 });
  const roleParam = params.get("role") ?? "";
  const sinceParam = params.get("since") ?? "";
  const boardRole = /^[A-Za-z0-9_-]{1,60}$/.test(roleParam) ? roleParam : "";
  const searching = !board && !explore && label === "" && q.length >= MIN_QUERY;
  const importing = !board && label !== "";

  try {
    const body = await account.withDb(estate.key, async (db) => {
      // Before the read-only transaction: the check may have to ask the database.
      const ready = await groupsReady(db);
      // One read-only transaction for the whole answer: the reads inside join it (see readOnly).
      return readOnly(db, async () => {
        if (imports) return { imports: await listImports(db), stages: await listStages(db) };
        // Which groups to keep. Below schema version 3 there are none, and nothing is filtered.
        let groups: ContactGroup[] | undefined;
        let allShown = false;
        if (ready) {
          if (named) groups = [named];
          else if (askedGroup !== "all" && !searching && !importing) {
            const on = groupsOn(await readSwitches(db), "contacts");
            if (on.length > 0) groups = on;
            else allShown = true;
          }
        }
        const meta = { groupFilter: groups ?? null, ...(allShown ? { allShown: true } : {}) };
        const inGroups = groups ? { groups } : {};
        if (explore) return { explore: await listExplore(db, memberId !== null ? { memberId } : { ...inGroups, ...(label !== "" ? { importLabel: label } : {}) }), ...meta };
        if (board) {
          // Taken before the read, so nothing that happens during it is missed next time.
          const asOf = new Date().toISOString();
          const since = Number.isNaN(Date.parse(sinceParam)) ? undefined : new Date(sinceParam).toISOString();
          return { board: await listBoard(db, { ...inGroups, ...(boardRole ? { role: boardRole } : {}), ...(since ? { since } : {}) }), asOf, ...meta };
        }
        if (label !== "") return { ...(await listImported(db, { label, ...sift, ...inGroups, today })), ...meta };
        if (searching) {
          // A search keeps its own order (best match first) unless a sort was asked for. The filters
          // run in the query, before its cap of 30.
          const found = await withWork(
            db,
            await searchContacts(db, q, { ...inGroups, ...(high ? { high } : {}), ...(stage !== "" ? { stage } : {}) }),
            today,
          );
          return { contacts: sort === "recent" ? found : sortHits(found, sort, flip), total: found.length, ...meta };
        }
        if (!high && sort === "recent" && stage === "") {
          const recent = await withWork(db, await recentContacts(db, ...(groups ? [{ groups }] : [])), today);
          return { contacts: recent, total: recent.length, ...meta };
        }
        return { ...(await listMembers(db, { ...sift, ...inGroups, today })), ...meta };
      });
    });
    return NextResponse.json(body);
  } catch (err) {
    // Name and code only: the message can carry connection details or contact data.
    console.error(
      `monsoon: contacts failed for ${estate.key}`,
      err instanceof Error ? err.name : "error",
      (err as { code?: string })?.code ?? "",
    );
    return NextResponse.json({ error: `Could not reach the ${estate.label} CRM` }, { status: 502 });
  }
}

export const GET = timedRoute("/api/monsoon/contacts", get);
