// The Codex plugin as a Git marketplace source (docs/adr/0003-git-marketplace-source.md). A release
// commits the built plugin (codex/) under plugins/mainsequence/ in a commit of its own, tagged
// plugin/v<version>, and the marketplace pins that commit: `codex plugin add` then installs with Git
// alone, with no Node.js, npm or registry download on the machine.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const REPOSITORY_URL = 'https://github.com/mainsequence-sdk/mainsequence-codex-plugin.git';
const PLUGIN_PATH = 'plugins/mainsequence';
const tagFor = version => `plugin/v${version}`;
// Git converts no line endings in the plugin, whatever core.autocrlf says on the machine: the POSIX
// launcher keeps `#!/bin/sh\n` and every file keeps the bytes that were verified.
const ATTRIBUTES = '* -text\n';
// The commit has no time or person of its own: the same build of the same source commit is the same
// commit, so the release publishes exactly the commit release:check verified.
const IDENTITY = { name: 'github-actions[bot]', email: '41898282+github-actions[bot]@users.noreply.github.com' };

function git(args, { cwd, env, input } = {}) {
  const result = spawnSync('git', args, { cwd, input, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024,
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', ...env } });
  if (result.error) throw new Error(`git could not run: ${result.error.message}`);
  if (result.status !== 0) throw new Error(`git ${args.join(' ')} failed: ${(result.stderr || result.stdout).trim()}`);
  return result.stdout.trim();
}

/** Every file of the plugin folder, sorted, with its executable bit. Codex copies only files and folders. */
function pluginFiles(dir) {
  const files = [];
  (function walk(relative) {
    const entries = fs.readdirSync(path.join(dir, relative), { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const entry of entries) {
      const name = relative ? `${relative}/${entry.name}` : entry.name;
      if (/[\n\t\\]/.test(entry.name)) throw new Error(`${name}: a plugin file name cannot hold a tab, newline or backslash.`);
      const file = path.join(dir, name);
      if (entry.isDirectory()) walk(name);
      else if (entry.isFile()) files.push({ name, file, executable: (fs.statSync(file).mode & 0o100) !== 0 });
      else throw new Error(`${name} is not a regular file or folder; Codex would not install it.`);
    }
  })('');
  return files;
}

/**
 * Writes the plugin in `pluginDir` to the Git object store in `gitDir` as a parentless commit whose tree
 * holds it at plugins/mainsequence/ with a .gitattributes that turns off line-ending conversion. File
 * modes come from the folder: 100755 where the owner may execute, 100644 elsewhere.
 */
function commitPlugin({ gitDir, pluginDir, version, source }) {
  if (process.platform === 'win32') throw new Error('Commit the plugin on macOS or Linux: Windows does not keep the executable bit Codex needs on the launcher.');
  assert.match(source.commit, /^[0-9a-f]{40}$/, 'the source commit');
  assert.match(String(source.time), /^\d+$/, 'the source commit time');
  const files = pluginFiles(pluginDir);
  if (files.some(file => file.name === '.gitattributes')) throw new Error('The built plugin has its own .gitattributes; the Git source writes it.');
  // No configuration of this machine reaches the commit: none from the system, the user or the environment,
  // and the repository's own commit encoding and signing are overridden below.
  const at = { cwd: os.tmpdir(), env: { GIT_DIR: gitDir, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_COUNT: '0', GIT_CONFIG_PARAMETERS: '' } };
  // --no-filters: the object holds the file's bytes, whatever attributes or core.autocrlf say.
  const blobs = git(['hash-object', '-w', '--no-filters', '--stdin-paths'], { ...at, input: files.map(file => file.file).join('\n') + '\n' }).split('\n');
  assert.equal(blobs.length, files.length, 'git hashed every plugin file');
  const attributes = git(['hash-object', '-w', '--no-filters', '--stdin'], { ...at, input: ATTRIBUTES });
  const entries = [`100644 ${attributes}\t${PLUGIN_PATH}/.gitattributes`,
    ...files.map((file, i) => `${file.executable ? '100755' : '100644'} ${blobs[i]}\t${PLUGIN_PATH}/${file.name}`)];
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-codex-git-source-'));
  try {
    const index = { ...at, env: { ...at.env, GIT_INDEX_FILE: path.join(work, 'index') } };
    git(['update-index', '--add', '--index-info'], { ...index, input: entries.join('\n') + '\n' });
    const tree = git(['write-tree'], index);
    const date = `${source.time} +0000`;
    const commit = git(['-c', 'i18n.commitEncoding=UTF-8', 'commit-tree', '--no-gpg-sign', tree, '-F', '-'], { ...at, input: commitMessage(version, source.commit),
      env: { ...at.env, GIT_AUTHOR_NAME: IDENTITY.name, GIT_AUTHOR_EMAIL: IDENTITY.email, GIT_AUTHOR_DATE: date,
        GIT_COMMITTER_NAME: IDENTITY.name, GIT_COMMITTER_EMAIL: IDENTITY.email, GIT_COMMITTER_DATE: date } });
    return { commit, tree, files: files.length + 1 };
  } finally { fs.rmSync(work, { recursive: true, force: true }); }
}

const commitMessage = (version, sourceCommit) => `MainSequence for Codex ${version}\n\nThe installable plugin in ${PLUGIN_PATH}/, built from ${sourceCommit}.\n`;

/** The source commit in a checkout: what the plugin was built from, and the time its commit carries. */
function sourceCommit(cwd) {
  return { commit: git(['rev-parse', 'HEAD'], { cwd }), time: git(['show', '-s', '--format=%ct', 'HEAD'], { cwd }) };
}

/**
 * What `codex plugin add` does with a git-subdir source before copying the plugin into its cache:
 * codex-rs/core-plugins/src/loader.rs, clone_git_plugin_source, in github.com/openai/codex. A partial
 * clone of every ref, a sparse checkout of the plugin's folder and a checkout of the pinned commit.
 */
function materialize({ url, path: subdir, ref, sha }, destination, env) {
  git(['clone', '--filter=blob:none', '--sparse', '--no-checkout', url, destination], { env });
  git(['sparse-checkout', 'set', '--no-cone', '--', subdir], { cwd: destination, env });
  if (sha) {
    git(['checkout', sha], { cwd: destination, env });
    const head = git(['rev-parse', 'HEAD'], { cwd: destination, env });
    if (head.toLowerCase() !== sha.toLowerCase()) throw new Error(`checked out Git SHA ${head} does not match requested SHA ${sha}`);
  } else if (ref) git(['checkout', ref], { cwd: destination, env });
  else git(['checkout'], { cwd: destination, env });
  return path.join(destination, subdir);
}

/** The marketplace's source for a published version. `version` is the catalog version the plugin's update check reads. */
const marketplaceSource = (version, commit) => ({ source: 'git-subdir', url: REPOSITORY_URL, path: PLUGIN_PATH, ref: tagFor(version), sha: commit, version });

/** An installed plugin folder has the built plugin's files, bytes and executable bits, plus the source's .gitattributes. */
function compareInstalled(installed, pluginDir) {
  const expected = pluginFiles(pluginDir), actual = pluginFiles(installed);
  assert.deepEqual(actual.map(file => file.name).sort(), ['.gitattributes', ...expected.map(file => file.name)].sort(), 'the installed plugin has exactly the built files');
  assert.equal(fs.readFileSync(path.join(installed, '.gitattributes'), 'utf8'), ATTRIBUTES);
  const byName = new Map(actual.map(file => [file.name, file]));
  for (const file of expected) {
    const copy = byName.get(file.name);
    assert.ok(fs.readFileSync(copy.file).equals(fs.readFileSync(file.file)), `${file.name} must keep its bytes`);
    assert.equal(copy.executable, file.executable, `${file.name} must ${file.executable ? '' : 'not '}be executable`);
  }
  return expected.length + 1;
}

/** Codex starts the MCP server's command from the plugin folder; when that command is a file in the plugin it must be executable there. */
function checkLaunchable(installed) {
  const servers = JSON.parse(fs.readFileSync(path.join(installed, '.mcp.json'), 'utf8')).mcpServers;
  for (const [name, server] of Object.entries(servers)) {
    if (path.isAbsolute(server.command) || !/[\\/]/.test(server.command)) continue;
    const command = path.join(installed, server.cwd ?? '.', server.command);
    assert.ok(fs.existsSync(command), `${name}: ${server.command} is missing`);
    assert.ok((fs.statSync(command).mode & 0o100) !== 0, `${name}: Codex runs ${server.command} directly, so it must be executable`);
  }
}

const compareVersions = (a, b) => a.split('.').map((n, i) => Number(n) - Number(b.split('.')[i])).find(n => n !== 0) ?? 0;

/** The public marketplace: one plugin, from npm or from its Git release tag, never newer than this source. */
function checkMarketplace(marketplace, pkg) {
  assert.equal(marketplace.name, 'mainsequence');
  assert.equal(marketplace.interface.displayName, 'MainSequence');
  assert.equal(marketplace.plugins.length, 1);
  const plugin = marketplace.plugins[0];
  assert.equal(plugin.name, 'mainsequence');
  const { source } = plugin;
  if (source.source === 'npm') {
    assert.equal(source.package, pkg.name);
  } else {
    assert.equal(source.source, 'git-subdir', 'The marketplace installs from npm or from the plugin\'s Git release tag');
    assert.deepEqual(Object.keys(source).sort(), ['path', 'ref', 'sha', 'source', 'url', 'version'], 'A Git source names url, path, ref, sha and version');
    assert.equal(source.url, REPOSITORY_URL, 'The Git source is this repository');
    assert.equal(source.path, PLUGIN_PATH, `The plugin is at ${PLUGIN_PATH} in the commit`);
    assert.equal(source.ref, tagFor(source.version), 'The ref is the version\'s plugin tag');
    assert.match(source.sha, /^[0-9a-f]{40}$/, 'Codex checks out exactly the pinned commit');
  }
  assert.match(source.version, /^\d+\.\d+\.\d+$/);
  assert.ok(compareVersions(source.version, pkg.version) <= 0, 'The marketplace cannot advertise a newer version than the source');
  assert.deepEqual(plugin.policy, { installation: 'AVAILABLE', authentication: 'ON_USE' });
  assert.equal(plugin.category, 'Productivity');
  return plugin;
}

module.exports = { REPOSITORY_URL, PLUGIN_PATH, ATTRIBUTES, tagFor, git, pluginFiles, commitPlugin, sourceCommit, materialize, marketplaceSource, compareInstalled, checkLaunchable, checkMarketplace };
