# MainSequence for Codex

MainSequence for Codex puts your MainSequence account inside Codex: sign in once, set up
and maintain your repositories and projects, message platform agents from chat, connect
project MCPs and call their tools, and follow deployments. It is the Codex plugin
`mainsequence@mainsequence`, published as a release commit of this repository and as the npm
package `@dev-mainsequence/codex-plugin`.

It is built on the shared [MainSequence developer tooling](https://github.com/mainsequence-sdk/mainsequence-devtools),
which also powers the [VS Code extension](https://github.com/mainsequence-sdk/ms-vscode-extension)
and the [Claude Desktop plugin](https://github.com/mainsequence-sdk/mainsequence-claude-desktop).
All three share one saved session on your machine with the `mainsequence` and
`command-center-sdk` command lines.

## Install

You need the Codex desktop app or the Codex CLI, Git and a MainSequence account. You don't
need to install Node.js or npm. Each release comes with a MainSequence program for macOS (Apple silicon
and Intel), Linux (x64 and arm64) and Windows (x64 and arm64): the plugin's server, hook and runner with Node.js in
one executable. A machine without Node.js 22 or newer downloads its program once per
version (about 30 MB, checked against the SHA-256 pinned in the plugin); a machine with
Node.js 22 or newer runs the plugin on it and downloads nothing. Repository setup needs Git and SSH; Python repositories need `uv`,
Vite + React repositories need npm; **Pull image** and **Run locally** need Docker. The plugin
runs on macOS, Linux and Windows; on Windows the shared sign-in is kept in Credential Manager.

Install it from a chat, in the Codex desktop app or the CLI. Send:

```text
Install the MainSequence plugin: run `codex plugin marketplace add mainsequence-sdk/mainsequence-codex-plugin`, then `codex plugin add mainsequence@mainsequence`.
```

![Installing MainSequence from a Codex chat: send the message, choose Yes, proceed for each command, trust the hook and start a new chat](docs/images/install-from-chat.svg)

1. Both commands download from the network, which Codex's default sandbox blocks, so
   Codex asks before each one: "Would you like to run the following command?" Choose
   **Yes, proceed**.
2. Codex adds the `mainsequence` marketplace from this repository and installs the
   plugin.
3. Review and trust the plugin's two hooks: `/hooks` in the CLI, or the hook prompt in the
   desktop app. One gets MainSequence ready when a chat starts; the other runs `/ms`
   commands. Installation does not trust hooks, and `/ms` commands do not run until the
   hooks are trusted.
4. Start a new chat, or toggle MainSequence off and on in the desktop Plugins settings to
   reload an existing chat. The chat that ran the install needs this too. On a machine
   that downloads MainSequence's program, the first message of the first chat shows
   "Getting MainSequence ready for this computer (downloads once per version)" until the
   download ends.

From a terminal, run the same two commands, then do steps 3 and 4:

```sh
codex plugin marketplace add mainsequence-sdk/mainsequence-codex-plugin
codex plugin add mainsequence@mainsequence
```

Codex clones the plugin's release commit from this repository with Git; the commit contains
the compiled plugin and the exact MainSequence developer tooling it was built with, so the
machine needs neither Node.js nor npm to install it. CI checks the pinned commit out from
GitHub and runs it.

The panel header always shows the plugin's version and whether a newer one is published.
**Update to …** asks first, then runs Codex's own plugin commands; start a new chat to use
the new version. If those commands cannot run from the chat, the panel shows them to run
yourself. To update from a chat, send:

```text
Update the MainSequence plugin: run `codex plugin marketplace upgrade mainsequence`, then `codex plugin add mainsequence@mainsequence`.
```

From a terminal, run the same two commands, then start a new chat:

```sh
codex plugin marketplace upgrade mainsequence
codex plugin add mainsequence@mainsequence
```

If you added the marketplace from the devtools repository (before 2026-10-24), replace it
once. The plugin keeps its name, and your sign-in and saved MCP connections are not stored
by the plugin, so nothing else changes:

```sh
codex plugin marketplace remove mainsequence
codex plugin marketplace add mainsequence-sdk/mainsequence-codex-plugin
codex plugin add mainsequence@mainsequence
```

## Sign in and choose an environment

Ask Codex to **open MainSequence**. The panel has **Home, Code, Releases, Projects, Agents,
Tools, Activity** and **Settings**.

Account checks, searches and tool calls work directly in chat without opening the panel.
If Codex shows an **Open MainSequence** button in a chat card, select it to expand the panel.

1. In **Settings**, choose **Sign in with browser**. The hosted MainSequence login opens in
   your browser; account creation is part of that flow. The session is saved in your
   operating system's credential store (the login Keychain on macOS, Secret Service on
   Linux), where the VS Code extension, the Claude Desktop plugin and the MainSequence
   command lines find it too. **Check connection**, **Renew session** and **Sign out** are
   in the same place.
2. The backend defaults to `https://api.main-sequence.app`. If your organization runs its
   own MainSequence deployment, set its API URL as the backend in Settings before signing
   in. Set the **Command Center URL** there as well, so project and repository links open
   in Command Center.
3. **Home** shows the **Tutorial**: the onboarding steps Command Center's Tutorial shows,
   with what is done. Steps done in Command Center say so and open it. A step done here
   shows its note and what completes it, and **Ask Codex** drafts a request in Codex for you to
   send: set up the step's repository on this computer if it is not there yet, then continue its
   tutorial up to that step. Mark, turn off, turn on or redo any step there.
4. Pick an **organization environment** in the panel header. Agents, MCPs, projects and
   deployments are shown for that environment, and MainSequence tools Codex calls are
   bound to it.

From chat, `/ms login --backend https://api.main-sequence.app` does the same sign-in, and
`/ms auth-status --check` verifies it.

The plugin signs in as itself, under the client id `mainsequence-codex-plugin`, so
MainSequence can tell that you connected Codex. If another MainSequence tool is already
signed in on the machine, Codex asks for this sign-in once, then uses the shared session;
the tools already signed in stay signed in. Until then the panel shows you signed out and
`/ms auth-status` says **Not signed in from Codex yet**.

A sign-in lasts a fixed time that the backend sets (five days by default); renewing the
session does not extend it. From a day before it ends, the panel header and the account in
`/ms` results say **MainSequence session ends** with the local time and point to
`/ms login`. Once it has ended, they say when and ask you to sign in again. A refused
permission (HTTP 403) shows its message as an ordinary error: signing in again does not
change it.

## What you can do

- **Agents.** Browse the environment's agents with their descriptions, skills and example
  questions. **Talk** prepares a conversation without sending anything. Choose **Message**
  or **Task** when the agent supports both, write your message and **Send in Codex**: the
  agent's reply comes back through a MainSequence tool and stays in the chat's context.
  If you stop Codex mid-send, **Messages and recovery → Recover in Codex** delivers the
  same request once more without sending it twice; a request with an unknown outcome is
  blocked rather than resent. Nothing is ever sent automatically.
- **Tools.** Connected project MCPs of the environment come first; **Add MCP** searches
  the environment's releases. Every tool of a connected MCP is registered in Codex as
  `ms_<tool>_<hash>` with the project's own schema, so "list my CRM contacts" is one
  ordinary tool call. You can also just ask: "Which internal MCPs are available?", "Add
  metatable-mcp", "Use it to list my tables." See
  [conversational project MCP connections](docs/conversational-mcp.md). A project MCP that
  has scaled to zero can take over a minute to answer its first call; the plugin waits.
- **Code.** Your account's repositories and the local copies under your repositories
  folder. **Set up** clones a repository into
  `<folder>/<organization>/code-repositories/<name>-<uid>` with its deploy key and writes
  an endpoint-only `.env`, optionally installing dependencies. It shows the full path and
  asks before it changes anything. A copy in
  `<folder>/<organization>/projects/` is listed and used where it is. A local repository
  offers status, dependency sync and install, SDK update, instructions and skills updates,
  legacy credential cleanup, **Pull image** and **Run locally** for a Python repository
  (the image the platform runs its code on, and a start of one Job, API, Agent or static
  site on this computer the way the platform would, before a push), and a confirmed
  delete.
- **Projects.** The environment's MainSequence projects with their repository branches.
  **Set up locally** first shows the full path of the project's folder and what goes in it;
  once you confirm, it prepares every member branch in its own
  checkout and hands the workspace to Codex, with a project `AGENTS.md`.
- **Releases.** The deployment history of the environment's APIs, agents and static
  sites, as in Command Center: one row per deployment, newest first, with repository,
  release, branch, commit, date and time, state, stages, duration and source. No workflow
  runs, Jobs or image builds. It opens on the last day (or 7, 30 or 90); filter by type,
  or by the repository of a local folder (**Code → View releases**). A deployment opens
  its stages and logs. Times are in the machine's time zone, which the panel names.
  Read-only. While the history is shown, the panel checks every 30 s only the deployments
  queued or running, so one that starts after the read appears by itself, and reads the
  history again once one ends or starts; checks wait while the panel is hidden and pause
  after an hour in which nothing started or ended (**Refresh** starts them again).
- **Deployments.** The latest run of a repository branch, its stages and logs, and the
  environment's deployment history, including jobs and images. A running deployment's
  details are read again every 10 s while they are on screen, with the same pauses.
  Read-only.
- **Ask about deployments.** "What is deploying right now?", "What was deployed this
  week?", "Wait for that deployment to finish." Codex reads the release deployment
  history and what is deploying with `mainsequence_workspace`, and waits for a deployment
  at most two minutes per call, calling again while it still runs. None of these reads
  deploys anything.
- **Activity.** Running and finished operations with progress, results and cancellation.
- **`/ms` commands.** In Codex desktop, type `/ms`, select **ms** from the slash menu,
  append the arguments and submit, for example `/ms --help`, `/ms status`, `/ms sync`.
  Where the slash menu has no **ms** (the Windows app lists skills under `$`), type `$ms`
  and select **ms** there instead. The
  plugin's hook runs the command before the model sees it and shows the result; `--json`
  returns the structured result. Ordinary prompts pass through untouched. The Codex CLI
  rejects custom `/ms` input, so use the bundled command line there:
  `npx -p @dev-mainsequence/codex-plugin ms-devtools --help`.

[Capabilities and host differences](docs/agents-tools-panel.md) lists every surface,
what stock Codex can and cannot expose, and which MainSequence operation each plugin
tool uses.

## Troubleshooting

- **`/ms` reaches the model or answers "the hook must be enabled and trusted".** Trust the
  hook (`/hooks`), then start a new chat.
- **The first message waits on "Getting MainSequence ready for this computer".** MainSequence
  is downloading its program for this machine, once per version. If it does not finish,
  check the connection or proxy, then start a new chat.
- **The panel says you are not signed in.** Use **Settings → Sign in with browser**, or
  `/ms login --backend <url>`. One sign-in per backend is kept on the machine. If another
  MainSequence tool is signed in already, this is Codex's own first sign-in; that tool stays
  signed in.
- **A newly connected MCP's tools are missing.** Tools connected in the current chat are
  registered for the next chat; until then Codex uses them through the plugin's own
  `mainsequence_tools` / `mainsequence_call_tool`.
- **A project tool times out.** Cold project MCPs are slow on their first call; the plugin
  allows up to five minutes. Check the project's deployment in **Deployments**.
- **Codex cannot start the plugin.** Unless the machine has Node.js 22 or newer, the first
  start of each version downloads MainSequence's program from this repository's GitHub
  release. Without a connection to GitHub, install Node.js 22 or newer, or set
  `MAINSEQUENCE_NODE` to a Node.js 22 or newer for Codex. **Settings** shows runtime
  diagnostics.

## Development

- `src/` is the plugin: `runner.ts` (the `/ms` hook and the `ms-devtools` command line),
  `hosts/codex.ts` and `hosts/codexPresentation.ts` (command parsing and output), and the
  `panel-server` with the MainSequence panel and the `mainsequence_*` tools.
- `manifests/codex/` holds the Codex manifest, hooks, skills and icons;
  `scripts/build-codex.cjs` compiles `src/` and writes the installable artifact to `codex/`,
  with every needed devtools module vendored, and mirrors it to the package root for
  `npm pack`. An installed plugin needs neither this checkout nor an npm download.
- `.agents/plugins/marketplace.json` is the public marketplace Codex reads from this
  repository. It names the last published version: the npm package, or the release's own
  Git commit, tagged `plugin/v<version>`, which Codex installs with Git alone
  ([ADR 0003](docs/adr/0003-git-marketplace-source.md)).
- `tests/dependency-boundary.test.cjs` forbids private devtools imports; shared behaviour
  comes only from the exact `@dev-mainsequence/devtools` package API.

```sh
npm ci --ignore-scripts
npm run build
codex plugin marketplace add /absolute/path/to/mainsequence-codex-plugin/artifacts/local-marketplace
codex plugin add mainsequence@mainsequence-local
```

`npm ci --ignore-scripts` installs the pinned devtools from the registry with the integrity
in `package-lock.json`. For a devtools version that is not published yet,
`node scripts/install-devtools.cjs /path/to/dev-mainsequence-devtools-<version>.tgz` stages
that archive without changing the registry pin; CI does the same. Before tagging a release,
confirm `npm view @dev-mainsequence/devtools@<pinned version> dist.integrity` equals the
lockfile entry.

`npm run release:check` type-checks, builds, runs the tests, checks the release metadata,
the marketplace and the documentation, packs the standalone artifact and the npm archive,
and verifies the npm archive and the plugin's Git commit as Codex installs them;
`node scripts/verify-git-source.cjs --codex` also installs that commit with the Codex CLI in
an isolated `CODEX_HOME`. With the built plugin installed and
trusted in a Codex host, `npm run verify:codex` runs real app-server turns against a
counted offline model fixture and `npm run verify:codex:reload` checks reloading in an
existing chat; set `MAINSEQUENCE_CODEX_BINARY` when the Codex CLI is not on `PATH`,
`CODEX_HOME` for an isolated home and `MAINSEQUENCE_CODEX_PLUGIN_ID` for a plugin installed
from another marketplace. `docs/local-development-backend.md` describes pointing a
workstation at a development backend.

To release: set the new version in `package.json`, `package-lock.json` and
`manifests/codex/.codex-plugin/plugin.json`, run `npm run release:check`, merge, and push
the tag `v<version>`. The release workflow repeats the checks from the published devtools
archive and publishes the verified npm archive with provenance through npm trusted
publishing. It also pushes the tag `plugin/v<version>`: the verified plugin in
`plugins/mainsequence/` of a commit of its own, built from the commit `v<version>` tags. A
manual run publishes only from that tag. Published versions and tags are immutable. Write the
release notes on the GitHub release of `v<version>`. After publishing, advance
`.agents/plugins/marketplace.json` to the published version. For the Git source, copy the
entry the release job's summary shows; `node scripts/verify-git-source.cjs --published`
checks out the pinned commit from GitHub as Codex does and runs it. For the npm source, read
the archive's integrity from the registry first
(`npm view @dev-mainsequence/codex-plugin@<version> dist.integrity`; a local `npm pack` has
another). The marketplace stays on the last published version while a release is being
prepared; `node scripts/check-marketplace.cjs` enforces that it never advertises an
unpublished one.
