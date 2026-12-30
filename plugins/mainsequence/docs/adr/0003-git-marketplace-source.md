# ADR 0003: The marketplace installs the plugin from Git

Date: 2026-12-17.

Status: Proposed. This repository's releases can publish the plugin to Git. The marketplace
moves to that source only after a release has published it and the owner approves the change.

## Context

The plugin runs without Node.js: each release ships compiled programs, and the launcher
downloads one when the machine has no Node.js 22 or newer. Installing it still needs npm.
The marketplace names an npm source, and for an npm source `codex plugin add` runs the
machine's own `npm pack` to fetch the archive (`codex-rs/core-plugins/src/npm_source.rs` in
[openai/codex](https://github.com/openai/codex)). A machine without npm cannot install the
plugin.

Adding the marketplace already needs Git: `codex plugin marketplace add
mainsequence-sdk/mainsequence-codex-plugin` clones this repository. Codex marketplaces offer
three plugin sources: local, Git and npm.

## How Codex installs a Git source

From the Codex source (`codex-rs/core-plugins/src/marketplace.rs`, `loader.rs` and
`codex-rs/plugin-materialization/src/store.rs`), checked with a real install by the Codex CLI:

- A Git source is `{"source": "git-subdir", "url", "path", "ref", "sha"}`, or
  `{"source": "url", ...}` with `path` optional. `url` is an `https`, `ssh` or `file` URL, a
  local path or `owner/repo`. `path` is a relative folder inside the repository.
- With a `path`, Codex runs `git clone --filter=blob:none --sparse --no-checkout <url>`, then
  `git sparse-checkout set --no-cone -- <path>`, then `git checkout <sha>`. It refuses the
  install unless `HEAD` is then exactly `sha`. Without `sha` it checks out `ref`. The clone
  fetches every branch and tag, but only the blobs of the checked-out folder.
- Without a `path`, the clone is complete and the plugin is the whole checkout.
- Codex reads the version from `.codex-plugin/plugin.json`. It copies the folder's files and
  subfolders into `$CODEX_HOME/plugins/cache/<marketplace>/<plugin>/<version>/` with
  `std::fs::copy`, which keeps permission bits. Symbolic links are skipped.
- `git checkout` writes an entry of mode `100755` executable, even with `core.fileMode=false`.
  With `core.autocrlf=true` (the Git for Windows default, and some people set it elsewhere)
  it rewrites LF line endings in text files to CRLF. The POSIX launcher becomes
  `#!/bin/sh\r\n`, which no shell runs.
- `codex plugin marketplace upgrade` reinstalls the marketplace's installed plugins from their
  current sources. Unknown fields in a source are ignored.

## Decision

**Each release publishes the built plugin as a Git commit of its own, tagged
`plugin/v<version>`.** The commit's tree holds the built plugin (`codex/`) at
`plugins/mainsequence/`, with every file's mode taken from the build: `100755` where the owner
may execute it, `100644` elsewhere. The tree adds `plugins/mainsequence/.gitattributes` with
`* -text`, so Git converts no line endings whatever the machine's settings. The commit has
no parent. Its author and committer are `github-actions[bot]`, dated with the source commit's
time, and its message names the source commit. The same build of the same source is therefore
always the same commit. The `plugin/` prefix keeps the tag out of the release workflow's `v*`
trigger.

**`npm run release:check` verifies that commit as Codex installs it.**
`scripts/verify-git-source.cjs` commits the build to a scratch repository and checks it out
with Codex's commands. The Git it uses converts line endings and ignores file modes, and reads
no other configuration. The check compares every byte and executable bit with `codex/`. It
checks that the MCP server's command is executable when it is a file in the plugin, then runs
the MCP server, the prompt hook and the runner from the checkout (`scripts/verify-package.cjs`
on a folder). It records the commit in `artifacts/git-source.json`. With `--codex` it also
installs the commit with the Codex CLI in an isolated `CODEX_HOME` and checks Codex's copy.

**The release workflow pushes the tag** after attaching the programs and before publishing to
npm. `scripts/publish-git-source.cjs` makes the commit again from the same build and refuses
anything other than the verified commit. It publishes only from the commit that `v<version>`
tags on GitHub. If the tag is missing it pushes it. If the tag already names the commit, a
rerun does nothing. If it names another commit, the release fails rather than move the tag.
The job summary shows the marketplace source for the release.

**The marketplace pins the commit:**

```json
{
  "name": "mainsequence",
  "source": {
    "source": "git-subdir",
    "url": "https://github.com/mainsequence-sdk/mainsequence-codex-plugin.git",
    "path": "plugins/mainsequence",
    "ref": "plugin/v<version>",
    "sha": "<the commit the release job printed>",
    "version": "<version>"
  },
  "policy": { "installation": "AVAILABLE", "authentication": "ON_USE" },
  "category": "Productivity"
}
```

`sha` decides what Codex installs: re-creating or moving the tag cannot change it. `ref`
names the tag for people. `version` is the catalog version the panel's update check reads,
as it reads it from the npm source today. Codex ignores it. The panel also reads the version
from `ref` if `version` is ever dropped. `scripts/check-marketplace.cjs` accepts this entry or
the npm one. In CI, `node scripts/verify-git-source.cjs --published` checks out the pinned
commit from GitHub as Codex does and runs it, so the pull request that changes the pin proves
it first.

npm publishing continues unchanged. Plugins installed from npm keep updating until the
marketplace moves, and the archive also carries the `ms-devtools` command line.

## Why a tagged commit of its own

- A Git source needs a ref whose tree holds the built plugin. Build output is not committed
  on `main`, and `runtime/program.txt` pins programs that only the release workflow builds.
- A commit with no parent can be made and pushed from any checkout, including CI's shallow
  one. It needs no history, and the scratch repository that verifies it holds exactly what
  GitHub will. A blob-filtered clone of a repository with shallow history hangs.
- `path` keeps the install small and clean. Codex downloads the pinned plugin's files rather
  than every release's, and the `.git` folder stays out of the plugin.
- A tag fits a release, which never changes. A branch would collect builds and invite pushes.

## Consequences

- Installing and updating need Git only, which adding the marketplace already needs. Nothing
  else is downloaded except the program on a machine without Node.js 22 or newer.
- On Windows, where Codex runs `runtime\mainsequence-run.cmd`, the executable bit does not
  matter. `* -text` gives the files the bytes the npm archive gives them.
- Each release adds one tag and one commit. A clone fetches the commits and trees of every
  tag, but blobs only for the pinned plugin.
- The owner should protect `plugin/v*` tags with a repository ruleset that forbids updating
  and deleting them and lets the release workflow create them.
- Plugins installed from npm move to the Git source with the same plugin id. The update in
  the panel, or `codex plugin marketplace upgrade mainsequence` and then
  `codex plugin add mainsequence@mainsequence`, reinstalls from the new source. Sign-in and
  saved connections are not stored in the plugin.

## Rollout

1. Release a version as today. The release job pushes `plugin/v<version>` and its summary
   shows the marketplace source.
2. Open the pull request that changes the marketplace entry to that source. In the README,
   replace "Codex installs the published npm package…" with: Codex clones the plugin's
   release commit from this repository with Git; the commit contains the compiled plugin and
   the exact MainSequence developer tooling it was built with, so the machine needs neither
   Node.js nor npm to install it. CI checks the pinned commit out from GitHub and runs it.
3. The owner reviews and merges.
