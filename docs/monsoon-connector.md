# Monsoon connector for Claude and ChatGPT

## What it is

A person adds Monsoon to their own Claude or ChatGPT, signs in to Monsoon once, and asks about their own pipeline there ("who should I chase this week?").

- Read-only. It cannot change anything.
- Eleven tools: `list_pipelines`, `find_contacts`, `get_contact`, `get_person`, `list_pipeline`, `pipeline_summary`, `chase_list`, `search_notes`, `recent_activity`, `list_todos`, `list_added_todos`.
- No Gmail or Granola lookups. A timeline line written by the Gmail job shows only that an email happened, when, and its direction: no subject, summary or link. Notes and entries typed by hand go out in full.
- What it reads goes to the person's chat app.

## Switching on

A push to `main` is the deploy, so the database step comes before anything is merged or pushed. Do these in this order.

1. From a checkout of this branch, run `npm run monsoon:admin migrate` on the accounts database. It only adds (new tables and two columns, schema version 10), can be run more than once, and is safe to run ahead of the code. Until it has run, the admin commands `status`, `person reset`, `forget` and `connector` fail on the missing tables (`person reset` rolls back cleanly).
2. Merge the branch and push. This deploys, with the connector still off.
3. In Vercel set `MONSOON_CONNECTOR=on`.
4. If the app is not served on `https://quantcloud.com`, also set `MONSOON_CONNECTOR_ORIGIN`. It must be exactly the host that the app and the Google sign-in callback are served on (`www.` and no `www.` are different hosts). Otherwise Connect and Disconnect are refused.
5. Redeploy, so that the variables take effect.
6. Before switching anyone on, fetch these three documents on the live host and check that the host in each equals `MONSOON_CONNECTOR_ORIGIN` (`https://quantcloud.com` if unset) and the host of the Google sign-in callback (`www.` or not):
   - `/.well-known/oauth-protected-resource`
   - `/.well-known/oauth-protected-resource/api/mcp`
   - `/.well-known/oauth-authorization-server`
7. Before `connector on` for any alpha user, check that the Alpha Access and Data Use Agreement covers their data being sent to the chat app they connect. OpenAI's App Developer Terms also ask for a privacy notice before personal data is processed.
8. Run `npm run monsoon:admin connector on <code> <owner-key>` for each person who should have it, starting with your own.

Nobody has access until step 8. `npm run monsoon:admin connector list <code>` shows who has it and which apps they have connected.

## Adding it in a chat app

The address is `https://quantcloud.com/api/mcp` (or your own origin followed by `/api/mcp`).

**Claude.** Add it as a custom connector in Claude's settings, using the address above. Claude offers custom connectors on Free (one only), Pro, Max, Ultra, Team and Enterprise. On Team and Enterprise an Owner adds it (Enterprise can also allow this through a custom role).

**ChatGPT.** Add it as a custom connector in developer mode, on the web. OpenAI officially documents this for Business, Enterprise and Edu plans only, with admins or owners in control. Whether Plus or Pro can add it is not confirmed.

Neither app has been tried against the live site yet.

## What the person sees

1. The chat app sends them to Monsoon. If they are not signed in, they sign in with company code and passcode, or with Google.
2. A consent page: "Connect <app> to Monsoon?", the pipelines it will read, the address the answer goes to, **Connect** and **Cancel**. If they are not switched on, it says so instead.
3. In Monsoon, **Your page**, under Connections: **Chat apps** with the address and **Copy**, then each connected app with the date and **Disconnect**. Disconnect takes effect at once.

## Switching off

- One person: `npm run monsoon:admin connector off <code> <owner-key>`. Their connections end at once and they have to connect again if switched back on. It prints the person, the company and how many apps it disconnected.
- Everyone: remove `MONSOON_CONNECTOR` and redeploy. Every connector address then answers 404. Existing connections are kept and work again if it is switched back on.
- Resetting a person's passcode, or `forget` for a company, also switches access off, so run `connector on` again if they should have it. Suspending a person ends their connections. Suspending a company stops its connections while it is suspended.

## Limits

60 calls a minute and 2,000 a day for each person. Beyond that the app is told to try again shortly.

## What is logged

One row for each tool call, each connect and each disconnect. A row holds the company, the person, the time, the tool, the pipeline and the app (a connect or disconnect has no tool or pipeline). Never the question or the answer.

Calls refused by the rate limit are not logged. A disconnect is logged only when it is done from **Your page**.
