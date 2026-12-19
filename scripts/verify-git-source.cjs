// Checks the plugin as Codex installs it from the Git marketplace source (scripts/lib/git-source.cjs).
//   node scripts/verify-git-source.cjs              commits the built plugin (codex/) to a scratch repository,
//       checks it out as Codex does and runs it there; writes artifacts/git-source.json, the commit a release
//       publishes (scripts/publish-git-source.cjs).
//   node scripts/verify-git-source.cjs --codex      also installs that commit with the Codex CLI in an isolated
//       CODEX_HOME and checks Codex's copy (MAINSEQUENCE_CODEX_BINARY, or codex on PATH).
//   node scripts/verify-git-source.cjs --published  checks out the commit the marketplace pins, from GitHub, as
//       Codex does, and runs it. A marketplace that still installs from npm has nothing to check.
// Checkouts run under a Git that converts line endings and ignores file modes (core.autocrlf=true,
// core.fileMode=false) and reads no other configuration: the plugin must arrive byte for byte, launcher executable.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const lib = require('./lib/git-source.cjs');
const root = path.resolve(__dirname, '..');
const pkg = require('../package.json');
const flags = new Set(process.argv.slice(2));
for (const flag of flags) if (!['--codex', '--published'].includes(flag)) throw new Error(`Unknown option ${flag}`);

/** A Git with line-ending conversion on and file modes ignored, and no other configuration of this machine. */
function strictGit(work) {
  const config = path.join(work, 'gitconfig');
  fs.writeFileSync(config, '[core]\n\tautocrlf = true\n\tfileMode = false\n');
  return { GIT_CONFIG_GLOBAL: config, GIT_CONFIG_NOSYSTEM: '1' };
}
/** Runs the installed plugin's MCP server, hook and runner (scripts/verify-package.cjs on a folder). */
// A published build is checked against what it records itself (its build-info), not this checkout's pins and tools.
function runPlugin(installed, version, published = false) {
  const result = spawnSync(process.execPath, [path.join(__dirname, 'verify-package.cjs'), installed, version, ...(published ? ['--published'] : [])], { cwd: root, encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`The plugin checked out from Git does not run: ${result.stderr || result.stdout}`);
  return result.stdout.trim();
}

function verifyBuild(work) {
  const pluginDir = path.join(root, 'codex');
  const manifest = JSON.parse(fs.readFileSync(path.join(pluginDir, '.codex-plugin', 'plugin.json'), 'utf8'));
  if (manifest.version !== pkg.version) throw new Error('Build the matching Codex artifact first (npm run build).');
  const remote = path.join(work, 'mainsequence-codex-plugin.git');
  lib.git(['init', '--bare', '--quiet', remote]);
  lib.git(['config', 'uploadpack.allowFilter', 'true'], { env: { GIT_DIR: remote } });
  const source = lib.sourceCommit(root);
  const { commit, tree, files } = lib.commitPlugin({ gitDir: remote, pluginDir, version: pkg.version, source });
  lib.git(['update-ref', `refs/tags/${lib.tagFor(pkg.version)}`, commit], { env: { GIT_DIR: remote } });
  // The scratch repository stands in for GitHub; everything else is the source the marketplace will name.
  const entry = { ...lib.marketplaceSource(pkg.version, commit), url: `file://${remote}` };
  const env = strictGit(work);
  const installed = lib.materialize(entry, path.join(work, 'checkout'), env);
  lib.compareInstalled(installed, pluginDir);
  lib.checkLaunchable(installed);
  console.log(runPlugin(installed, pkg.version));
  if (flags.has('--codex')) installWithCodex(work, entry, pluginDir, env);
  const record = { version: pkg.version, tag: lib.tagFor(pkg.version), commit, tree, built_from: source.commit, source: lib.marketplaceSource(pkg.version, commit) };
  fs.mkdirSync(path.join(root, 'artifacts'), { recursive: true });
  fs.writeFileSync(path.join(root, 'artifacts', 'git-source.json'), JSON.stringify(record, null, 2) + '\n');
  console.log(`The Git source of ${pkg.version} is commit ${commit} (${files} files, built from ${source.commit}): Codex checks it out byte for byte with its launcher executable. Recorded in artifacts/git-source.json.`);
}

/** The real `codex plugin add` from a marketplace naming the scratch repository, in an isolated CODEX_HOME. */
function installWithCodex(work, source, pluginDir, gitEnv) {
  const codex = process.env.MAINSEQUENCE_CODEX_BINARY || 'codex';
  const home = path.join(work, 'codex-home'), catalog = path.join(work, 'marketplace');
  const name = 'mainsequence-git-check';
  fs.mkdirSync(home); fs.mkdirSync(path.join(catalog, '.agents', 'plugins'), { recursive: true });
  fs.writeFileSync(path.join(catalog, '.agents', 'plugins', 'marketplace.json'), JSON.stringify({ name, interface: { displayName: 'MainSequence Git check' },
    plugins: [{ name: 'mainsequence', source, policy: { installation: 'AVAILABLE', authentication: 'ON_USE' }, category: 'Productivity' }] }, null, 2) + '\n');
  const env = { ...process.env, ...gitEnv, CODEX_HOME: home };
  const run = args => {
    const result = spawnSync(codex, args, { cwd: work, env, encoding: 'utf8' });
    if (result.error || result.status !== 0) throw new Error(`${codex} ${args.join(' ')} failed: ${result.error?.message || result.stderr || result.stdout}`);
    return result.stdout;
  };
  const version = run(['--version']).trim();
  run(['plugin', 'marketplace', 'add', catalog]);
  run(['plugin', 'add', `mainsequence@${name}`]);
  const row = JSON.parse(run(['plugin', 'list', '--json'])).installed?.find(item => item?.pluginId === `mainsequence@${name}`);
  assert.equal(row?.version, pkg.version, 'Codex lists the installed version');
  const cache = path.join(home, 'plugins', 'cache', name, 'mainsequence', pkg.version);
  assert.ok(fs.existsSync(path.join(cache, '.codex-plugin', 'plugin.json')), `Codex installed the plugin in ${cache}`);
  lib.compareInstalled(cache, pluginDir);
  lib.checkLaunchable(cache);
  console.log(`${version} installed ${row.pluginId} ${row.version} from the Git source; its copy keeps every byte and the launcher's executable bit.`);
}

function verifyPublished(work) {
  const plugin = lib.checkMarketplace(require('../.agents/plugins/marketplace.json'), pkg);
  if (plugin.source.source === 'npm') return console.log(`The marketplace installs ${plugin.source.package}@${plugin.source.version} from npm; it pins no Git source to check.`);
  const installed = lib.materialize(plugin.source, path.join(work, 'checkout'), strictGit(work));
  assert.equal(fs.readFileSync(path.join(installed, '.gitattributes'), 'utf8'), lib.ATTRIBUTES, 'The published plugin turns off line-ending conversion');
  lib.checkLaunchable(installed);
  console.log(runPlugin(installed, plugin.source.version, true));
  console.log(`The marketplace's ${plugin.source.ref} (${plugin.source.sha}) installs as Codex installs it.`);
}

const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-codex-git-source-'));
try { flags.has('--published') ? verifyPublished(work) : verifyBuild(work); }
catch (error) { console.error(error.message); process.exitCode = 1; }
finally { fs.rmSync(work, { recursive: true, force: true }); }
