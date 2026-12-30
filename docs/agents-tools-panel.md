# MainSequence for Codex: capabilities and host differences

The plugin implements the MainSequence panel's workflows in stock Codex. The Claude
Desktop plugin is a read-only behaviour and layout reference; its source and dependency
stay unchanged. No probe or custom Codex build is shipped.

## Capability matrix

| Surface | Implemented behavior |
| --- | --- |
| Header/navigation | MainSequence emblem, shared account with when its login ends, environment, Activity, Settings; Home/Code/Releases/Projects/Agents/Tools; compact rows and grouped details; host theme variables, neutral fallbacks and reduced-motion icons |
| Agents | Search/pages, real icons, defaults, descriptions, skills/examples; Talk prepares a stable session without sending; new conversations; drafts survive browsing; direct messages and task mode |
| Native context/recovery | Immutable request saved before native submission, at-most-once dispatch, durable receipts, same-ID recovery, uncertain sends blocked; native MCP results and labelled replies remain conversation context |
| Agent tasks | Accepted task receipt, get/wait/cancel, continue an owned saved task, outputs in native context; no task read/recovery resends the original message |
| Tools | Saved connections, Add MCP, connect/disconnect review, fresh schemas, explicit JSON tool-call review; catalog cache survives refresh failure; stable model-facing discovery/call tools |
| Code | Remote/local search, branch selection, setup with optional install; folder/type, status/resolve/SDK; sync/install/SDK update and preview; instructions/skills and preview/sync; environment cleanup; **Pull image** (the image the platform runs the repository on, through the repository's SDK) and **Run locally** (the resources that can be started on this computer, each with **Run in Codex**); local deletion preview and explicit confirmation |
| Projects | Search/pages, branch counts, descriptions, repository/branch links; local setup/update with Codex AGENTS.md; progress, cancellation, partial-effect reporting and explicit native workspace handoff |
| Releases | The deployment history of resource releases only (APIs, agents, static sites), as in Command Center: one row per deployment, newest first, over the last day by default or 7, 30 or 90, with type and local-repository filters, repository and release, branch, commit, start, state, stage progress, duration, source and error; pages; a deployment opens its stages and logs; dates and times in the machine's zone, named under the history; read-only. While the history is shown, `deployment-active` every 30 s, so a deployment that starts after the read appears by itself, and one re-read when one ends or starts; checks wait while hidden, never overlap and pause after an hour in which nothing started or ended |
| Deployments | Environment/branch history, pages, run/workflow stages, related runs, durations, errors, stage logs, log filtering/cursors; a running run's details re-read every 10 s while shown and visible, pausing after an hour; read-only |
| Tutorial | On Home: the platform's onboarding checklist, the same list as Command Center's Tutorial, in its order, grouped under You and Organization, with each step's status and done count; a step done in Command Center has an "In Command Center" header in another color and **Open in Command Center**, and is not guided here; a step's note follows its words; a step done here in Codex also shows what completes it, and every such step neither done nor turned off leads with **Ask Codex**, a native draft of one request, the same for every step and built only from its repository, its UID, title and what completes it, such as "If example-tutorial is not set up on this computer yet, set it up first with `mainsequence code-repository set-up-locally 6f0c…`. Continue the MainSequence tutorial in example-tutorial up to the step “Run the migration job”. Done when its migration job succeeded." (the setup is left out before the repository has a UID; sent only by the person; it changes no step). How to do such a step is the tutorial in its repository, with the guidance Codex reads there (`AGENTS.md`); Mark as done, Turn off, Turn on and Redo on every step. Read when Home is drawn and when the panel becomes visible again; never polled; folded once every step is done or turned off; hidden when it cannot be read (a person without an Organization) |
| Settings | Existing shared account, browser login, connection check, renewal, explicit shared sign-out; repositories folder/backend/Command Center settings; diagnostics and local scan |
| Activity | Agent receipts/tasks plus accepted workspace operations, progress, explicit cancellation and results; accepted workspace work survives panel close/native Stop while the server remains alive |

## What the plugin exposes automatically

Enabling MainSequence registers the plugin's bundled `mainsequence` MCP server and its 20
integration tools (17 model-visible and three app-only: the submission acknowledgement, the
plugin update and the onboarding step actions), plus one
`ms_<tool>_<hash>` tool for every tool of every saved project MCP connection, named and
bound exactly as the Claude Desktop plugin names and binds them. Those tools use the
shared devtools session. The plugin does not mirror the central platform `/mcp` catalog as
individual Codex functions, and saved connections do not become separate native MCP
configuration entries.

The registered project tools come from devtools' shared project-tool catalog
(`project-tool-catalog.json` beside `mcp-connections.json`, the same file, names, schemas
and result shape the Claude Desktop plugin uses; devtools ADR 0004). `tools/list` answers
from it at once; one chat's server refreshes it in the background when it is older than 15
minutes or after a connection or account change, and sends `tools/list_changed`. A listing
is scoped to this server's backend from the first `tools/list` on: the server resolves it
the way `auth-status` does (environment, shared preferences, default; no network) before
answering, so another backend's cached tools never appear in a chat (the first release
listed every cached scope until its first refresh). A call to an `ms_*` tool forwards to
`mcp-call` with the saved connection's backend, environment and release and returns the
remote tool's own content and `structuredContent`, with `summary`, `error` and `effects`
appended as in Claude. The catalog holds schemas only, never credentials or results; one
process refreshes at a time under a lock file, and a whole refresh is bounded (300 s by
default). A connection whose catalog cannot be read, or is not read within that budget,
keeps its earlier tools, is marked `unavailable` with the reason in the catalog file itself,
and is reported in `mainsequence_open` → `registeredTools.unavailable` by every process that
reads the file; a scope whose connections exist is never written empty and healthy (the
first release once wrote one after a 773 s refresh and reported nothing).
`MAINSEQUENCE_CODEX_TOOL_CATALOG=off` stops a server from reading or writing the catalog on
its own (the packaged test uses it); cached tools are still listed.

Codex starts a plugin's MCP server with `HOME`, `USER` and `PATH` only. On Linux the shared
sign-in is read with `secret-tool`, which reaches the Secret Service over the desktop's session
bus, so `.mcp.json` passes `DBUS_SESSION_BUS_ADDRESS` and `XDG_RUNTIME_DIR` on to the server.
Without them every read fails with `STORE_ERROR` ("The machine session could not be read")
and Codex shows "Couldn't display MainSequence".

Project MCP requests are slow when the project has scaled to zero: a first call to the
Production CRM measured 53–71 s, a warm one 7–10 s. `.mcp.json` therefore sets
`tool_timeout_sec: 300` (Codex's default is 60 s) and the server's own per-request limit is
290 s; devtools gives a project request 120 s and honours a tool's advertised
`_meta["mainsequence.ai/timeout-seconds/v1"]` up to 300 s. Error messages from devtools name
the endpoint, the request (`tools/call crm_contacts_list`) and the status, tell a timeout
from a connection failure, and keep a JSON-RPC error's own message; the server passes them
through unchanged. Every `INVALID_REQUEST` from the discovery layer names the argument and
what is accepted: a wrong `environmentUid` lists the account's environments; a release
known in another environment names that environment; an unknown release says which read
(`mainsequence_view connections` or `mainsequence_discover tools`) must come first; an
omitted `arguments` object on `mainsequence_call_tool` is an empty object; release ids match
regardless of case. `CONTEXT_CHANGED` carries its cause (`AUTH_REJECTED: The MCP endpoint
returned HTTP 401.`). Only `AUTH_REJECTED` and `NOT_AUTHENTICATED` end the view: `FORBIDDEN`
(HTTP 403, a permission the signed-in account lacks) keeps the context, and the panel, the
tools and `/ms` show its message as an ordinary error with no sign-in prompt.

Agent icons come inline from the platform's agent directory (`include_icons: true`); the
panel does not request individual icon URLs, and a missing or invalid image renders the
placeholder. While the Agents list or an agent's details stay on screen, the panel re-reads
what it shows once a minute (the same directory page, or the agent view) so an icon changed
in Command Center is redrawn in place; the list, drafts and scroll position stay. The timer
ends with the screen and pauses after 240 re-reads until the screen is opened again.

The server captures its panel resources at startup and runs from a stable home directory,
so a plugin update that removes an older plugin cache does not break an existing chat.
Explicitly selected MCP backends resolve independently of the working directory; a missing
directory needed for an implicit project lookup returns `CURRENT_DIRECTORY_UNAVAILABLE`
with recovery guidance.

## Stock Codex differences

These are host-integration differences, not reasons to omit domain functionality:

- **Native composer/footer extensions:** no exposed equivalent to Claude's custom
  footer slot, persistent selected-agent band above the native input, or interception
  of arbitrary native drafts. Codex uses the MCP App panel and its supported native
  draft/send bridge. The MainSequence opener can live where Codex supports MCP Apps.
- **External assistant bubbles without a model turn:** the panel cannot append arbitrary
  assistant transcript entries. Saved replies return as native MCP results and Codex
  presents them. They stay in context, with a Codex inference turn.
- **Dynamic top-level project tool registration:** stock Codex refreshes server status
  after `tools/list_changed` but does not rebuild model function schemas until a host
  plugin reload or a new chat. Project tools registered from the catalog cache are
  therefore those known when the chat's server started; fresh tools remain usable
  immediately through the stable `mainsequence_tools` / `mainsequence_call_tool` interface.
- **Native workspace/terminal controls:** the MCP App bridge exposes no native folder
  picker, automatic multi-root session attachment, signed-terminal environment injection,
  or start-in-devcontainer API. Folder paths, repository preparation, opening the OS
  folder and explicit native workspace handoff are implemented. The handoff is a native
  message, not proof that Codex attached every checkout. Runtime executable overrides
  belong to Codex's launch configuration, not to the running panel.

Workspace operations are retained for the server lifetime; they are not replayed after
server restart. Agent requests and receipts remain durable across restart. Native Stop does
not imply remote cancellation or rollback. The platform offers no reconciliation receipt
for an ambiguous message send, so the client blocks resend rather than claiming end-to-end
exactly-once delivery.

## Use

Ask Codex to open MainSequence. If a chat shows a compact card, select **Open MainSequence**
to expand it. Choose an environment. **Talk** prepares the
agent without an introductory send. Examples only fill a draft. **Send in Codex** saves
an immutable request before queuing its native relay; **Draft** prepares the native input.
Use **Messages and recovery** on the same request after interruption. **Activity** offers
owned task controls and workspace progress. Mutating workspace and MCP controls show the
selected target and explicit review; destructive operations require a fresh core preview.

Agent messaging in detail: the panel first saves an immutable request, then submits a
native message containing only the saved request ID and relay instructions. Codex calls
`mainsequence_agent_request` and quotes the returned `receipt.message`, labelled with the
agent name. The host obtains chat identity from Codex's thread metadata; tool arguments
cannot supply it, and a global panel without a chat can browse but cannot message. Records
are scoped by host, chat, backend and verified shared account and live in private local
application data under `MainSequenceCLI/agent-delivery-v1`, which holds messages and
receipts, never credentials. Pending messages can be cancelled and expire after 24 hours;
failed preparation with zero dispatches can be recovered under the same ID; errors after
dispatch are never retried; after a process dies during send, or a transport response is
ambiguous, the request is **uncertain** and resend is blocked. A new request must never be
used to bypass an uncertain one.

Client id: every devtools session and dispatcher the plugin builds names the client id
`mainsequence-codex-plugin`, so the authorize URL and the token exchange of a sign-in from
the panel, `mainsequence_settings` or `/ms login` carry it. On a machine where another
MainSequence tool is signed in with the shared session and Codex has not, devtools reports
`authenticated: false` with `clientSignInRequired: true` and refuses requests with
`NOT_AUTHENTICATED` until Codex signs in once. The panel then shows the account signed out
and offers **Sign in with browser**; `/ms auth-status` and `/ms status` say "Not signed in
from Codex yet" and point to `/ms login`. After that sign-in, which devtools records in
`client-sign-ins.json` beside the shared state, every later process uses the shared session.

Login end: a saved login ends at a fixed moment, its refresh token's expiry, which
devtools reports as `sessionEndsAt` in `auth-status`; renewing does not move it.
`mainsequence_open` returns it with the account. From a day before, the header's account
dot turns amber and the header says "MainSequence session ends today at 14:30 — sign in
again (/ms login)", in local time. Once it has passed, devtools reports the account signed
out without contacting the backend, and the header shows **Session ended** with when it
ended. While the panel stays open, a timer redraws the header at the warning and at the end;
the next request then refuses the old view and asks for a refresh. The account in
`/ms login`, `/ms auth-status`, `/ms refresh-token` and `/ms status` results gives the same
warning and end, and otherwise names when the login ends.

Plugin version and update: the panel header always shows the running plugin version. When
the panel opens, the server compares it with the `mainsequence` catalog on this
repository's default branch and with the copy Codex has installed (`codex plugin list
--json`, run with the Codex binary that started the server; nothing else named `codex` is
run). One successful check serves the chat's panels for 30 minutes; **Check for updates**
reads again. The header then shows **Up to date**, **Update to** the published version,
or that a newer version is installed and needs a new chat. **Update to** asks for
confirmation, then runs `codex plugin marketplace upgrade mainsequence` and `codex plugin
add mainsequence@mainsequence`. The running chat keeps its version: the server captured its
files at start and keeps working after Codex removes the old version's folder. When Codex's
commands cannot run, the plugin came from another marketplace, or the update fails, the
panel shows the two commands to run in a terminal. The tool is app-only, so the model never
updates the plugin.

## Boundaries

| MCP tool | Public devtools operations |
| --- | --- |
| `mainsequence_open` | Data only. Returns the account, environments, context ID and registered tools using `auth-status`, verified `auth-status` and `mcp-environments` |
| `mainsequence_open_panel` | Shows the panel on explicit request. Only this tool links to the UI resource |
| `mainsequence_discover` | `agents-list`, or `mcp-discover` with `enrichNames: true` plus `mcp-list` with `readOnly: true`; all use `expectedAccount` |
| `mainsequence_tools` | Fresh `mcp-tools` for a discovered or saved release, using `expectedAccount` |
| `mainsequence_view` | Agent details/assets, saved connections, projects, repository discovery and shared preferences |
| `mainsequence_connection` | Explicit scoped `mcp-add` / `mcp-remove` |
| `mainsequence_call_tool` | Explicit `mcp-call`, with fresh catalog/access checks in devtools |
| `mainsequence_agent_prepare` | Durable shared agent session preparation without an introductory message |
| `mainsequence_stage_message` | Durable immutable request staging, bound to native chat/account/environment |
| `mainsequence_agent_request` | Same-ID delivery or cancellation before dispatch |
| `mainsequence_agent_status` | Saved request/receipt list, get and wait; no sending |
| `mainsequence_agent_task` | Owned saved-task get, wait and cancellation |
| `mainsequence_submission` | App-only native submission acknowledgement bookkeeping; no remote dispatch |
| `mainsequence_workspace` | Scoped repository/SDK/local status, previews and public deployment reads: history, runs, logs, resource release deployment history (`deployment-release-history`), those in progress (`deployment-active`) and `deployment-wait`, at most 120 s per call |
| `mainsequence_action` | Reviewed allowlisted devtools repository/project operations |
| `mainsequence_operations` | Host-owned accepted-operation status and cancellation |
| `mainsequence_settings` | Public shared preferences and existing shared-session login/renewal/sign-out |
| `mainsequence_onboarding` | `onboarding` with `expectedAccount`: the person's checklist, read-only; needs a contextId but no environment. Codex plans or does only `harness` steps, in the step's repository: set up first with `mainsequence code-repository set-up-locally <repositoryUid>` when it is not on this computer yet, which leaves it connected to MainSequence, then by following its tutorial and guidance (its `AGENTS.md`) until what `completedWhen` says; it never makes up steps the repository does not have. Marking a step is app-only (`mainsequence_onboarding_step`): when `completedWhen` says the step is marked done, Codex checks the rest, then asks the person to mark it done in the panel |
| `mainsequence_onboarding_step` | App-only: `onboarding-step` (Mark as done, Turn off, Turn on, Redo) with `expectedAccount`, or `onboarding-link` with the saved Command Center URL |
| `mainsequence_plugin` | App-only plugin version check against the published catalog, and the confirmed update through Codex's plugin commands |

The discovery tools are model- and app-accessible and return useful structured results
without a UI. Their arguments are allowlisted; they do not accept arbitrary devtools
actions. Context identifiers are short-lived server memory, not agent session IDs or a new
persistent settings store. Restarting the MCP process requires refreshing the panel.

Saved connections are read with devtools' read-only listing, without migrating or writing
them. Public typed results replace host-side backend response parsing. Devtools binds the
actual request and retry credentials to the selected account; the plugin keeps local
backend-change checks, context IDs and late-view rejection. No private package imports or
independent MainSequence HTTP client exist in the plugin.

The panel requests fullscreen in the resource metadata and during initialization. It waits
for fullscreen before showing the account or loading the directory. Restored inline cards
and cards with no reported display mode show only an expand button.

When Codex returns the expanded view to chat, the panel hides its contents immediately
and reports the button's height. It asks Codex to dismiss the view once, unless the person
has edited a field or is sending a message. Codex controls whether the card remains in
the conversation. Expanding a retained card reuses the loaded view. Both startup and
refresh use the same data-only `mainsequence_open` that chat uses for context reads.

The UI uses the public MCP Apps JSON-RPC bridge. All colors, typography and radii prefer
host CSS variables, with neutral light/dark fallbacks. Data is rendered as text, including
external descriptions. The UI has no external fetches, scripts or fonts and declares empty
connection/resource CSP lists. Its resource URI includes a build hash; the server captures
immutable HTML at startup and the panel checks its identity before using results.

The developer-command hook and the conversational MCP skill keep their own behaviour.
Those explicit workflows retain their existing mutations; directory and schema inspection
stay read-only. Agent messaging uses the durable workflow above.

## Verification

`npm run release:check` type-checks, builds, runs the Node tests, checks release metadata,
the marketplace and the documentation, packs the standalone artifact and the npm archive,
and verifies the npm archive as Codex installs it, without `node_modules` or the source
checkout. `npm run verify:codex` and `npm run verify:codex:reload` run real app-server turns
against a counted offline model fixture in an isolated Codex home. Live acceptance against
a real backend is recorded in each release's pull request and GitHub release, not here.
