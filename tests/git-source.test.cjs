// The Git marketplace source (scripts/lib/git-source.cjs): the commit a release publishes, the checkout
// Codex makes of it, the marketplace entry that pins it and the release step that pushes its tag.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const lib = require('../scripts/lib/git-source.cjs');
const pkg = require('../package.json');

const posix = process.platform !== 'win32';
const SOURCE = { commit: '0123456789abcdef0123456789abcdef01234567', time: '1767225600' };
const LAUNCHER = '#!/bin/sh\nexec node "$@"\n';
const MIXED = 'one\r\ntwo\nthree\r\n';

/** A scratch folder and a Git that reads only the configuration given here: none, or a hostile one. */
function scratch(t, config = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-git-source-test-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, 'gitconfig'), config);
  const env = { GIT_CONFIG_GLOBAL: path.join(dir, 'gitconfig'), GIT_CONFIG_NOSYSTEM: '1', GIT_AUTHOR_NAME: 'Fixture', GIT_AUTHOR_EMAIL: 'fixture@example.test', GIT_COMMITTER_NAME: 'Fixture', GIT_COMMITTER_EMAIL: 'fixture@example.test' };
  const saved = {};
  for (const [key, value] of Object.entries(env)) { saved[key] = process.env[key]; process.env[key] = value; }
  t.after(() => { for (const [key, value] of Object.entries(saved)) value === undefined ? delete process.env[key] : process.env[key] = value; });
  return dir;
}
/** A small built plugin: an executable launcher the MCP server starts, a plain file and one with mixed line endings. */
function plugin(dir, version = pkg.version) {
  const files = { '.codex-plugin/plugin.json': JSON.stringify({ name: 'mainsequence', version }) + '\n',
    '.mcp.json': JSON.stringify({ mcpServers: { mainsequence: { command: './runtime/mainsequence-run', args: ['./dist/panel-server.js'], cwd: '.' } } }) + '\n',
    'runtime/mainsequence-run': LAUNCHER, 'runtime/program.txt': 'sha256 linux-x64 0000\n', 'dist/panel-server.js': '"use strict";\n', 'docs/mixed.txt': MIXED };
  for (const [name, text] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(dir, name)), { recursive: true }); fs.writeFileSync(path.join(dir, name), text); }
  fs.chmodSync(path.join(dir, 'runtime/mainsequence-run'), 0o755);
  return dir;
}
function bare(dir) {
  lib.git(['init', '--bare', '--quiet', dir]);
  lib.git(['config', 'uploadpack.allowFilter', 'true'], { env: { GIT_DIR: dir } });
  return dir;
}
const hostile = '[core]\n\tautocrlf = true\n\tfileMode = false\n';

test('a release commits the built plugin under plugins/mainsequence with its file modes, the same commit every time', { skip: !posix }, t => {
  const dir = scratch(t), remote = bare(path.join(dir, 'remote.git')), built = plugin(path.join(dir, 'codex'));
  const first = lib.commitPlugin({ gitDir: remote, pluginDir: built, version: pkg.version, source: SOURCE });
  const again = lib.commitPlugin({ gitDir: remote, pluginDir: built, version: pkg.version, source: SOURCE });
  assert.deepEqual(again, first, 'the same build of the same source is the same commit');
  assert.equal(first.files, 7);
  const at = { env: { GIT_DIR: remote } };
  const body = lib.git(['cat-file', '-p', first.commit], at);
  assert.doesNotMatch(body, /^parent /m, 'the commit has no parent: any checkout can make and push it');
  assert.match(body, new RegExp(`^author github-actions\\[bot\\] <[^>]+> ${SOURCE.time} \\+0000$`, 'm'));
  assert.match(body, new RegExp(`built from ${SOURCE.commit}`));
  const tree = lib.git(['ls-tree', '-r', first.commit], at).split('\n').map(line => line.split(/\s+/)).map(([mode, , , name]) => `${mode} ${name}`);
  assert.deepEqual(tree.sort(), ['100644 plugins/mainsequence/.codex-plugin/plugin.json', '100644 plugins/mainsequence/.gitattributes', '100644 plugins/mainsequence/.mcp.json',
    '100644 plugins/mainsequence/dist/panel-server.js', '100644 plugins/mainsequence/docs/mixed.txt', '100644 plugins/mainsequence/runtime/program.txt', '100755 plugins/mainsequence/runtime/mainsequence-run']);
  const shown = spawnSync('git', ['show', `${first.commit}:plugins/mainsequence/docs/mixed.txt`], { env: { ...process.env, GIT_DIR: remote }, encoding: 'utf8' });
  assert.equal(shown.stdout, MIXED, 'the object holds the file\'s own bytes');
  const other = lib.commitPlugin({ gitDir: remote, pluginDir: built, version: pkg.version, source: { ...SOURCE, commit: 'f'.repeat(40) } });
  assert.notEqual(other.commit, first.commit, 'the commit names its source');
  assert.equal(other.tree, first.tree);
});

test("the machine's Git configuration does not change the commit", { skip: !posix }, t => {
  const dir = scratch(t), built = plugin(path.join(dir, 'codex'));
  const clean = lib.commitPlugin({ gitDir: bare(path.join(dir, 'clean.git')), pluginDir: built, version: pkg.version, source: SOURCE });
  const configured = bare(path.join(dir, 'configured.git'));
  for (const [key, value] of [['i18n.commitEncoding', 'ISO-8859-1'], ['commit.gpgSign', 'true'], ['user.name', 'Someone Else']]) lib.git(['config', key, value], { env: { GIT_DIR: configured } });
  fs.writeFileSync(path.join(dir, 'gitconfig'), '[i18n]\n\tcommitEncoding = ISO-8859-1\n[commit]\n\tgpgSign = true\n');
  const saved = { count: process.env.GIT_CONFIG_COUNT, key: process.env.GIT_CONFIG_KEY_0, value: process.env.GIT_CONFIG_VALUE_0 };
  Object.assign(process.env, { GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'i18n.commitEncoding', GIT_CONFIG_VALUE_0: 'ISO-8859-1' });
  try {
    assert.deepEqual(lib.commitPlugin({ gitDir: configured, pluginDir: built, version: pkg.version, source: SOURCE }), clean);
  } finally {
    for (const [name, value] of [['GIT_CONFIG_COUNT', saved.count], ['GIT_CONFIG_KEY_0', saved.key], ['GIT_CONFIG_VALUE_0', saved.value]]) value === undefined ? delete process.env[name] : process.env[name] = value;
  }
});

test('a plugin with a link or its own .gitattributes is refused', { skip: !posix }, t => {
  const dir = scratch(t), remote = bare(path.join(dir, 'remote.git'));
  const linked = plugin(path.join(dir, 'linked'));
  fs.symlinkSync('mainsequence-run', path.join(linked, 'runtime', 'run'));
  assert.throws(() => lib.commitPlugin({ gitDir: remote, pluginDir: linked, version: pkg.version, source: SOURCE }), /runtime\/run is not a regular file/);
  const attributed = plugin(path.join(dir, 'attributed'));
  fs.writeFileSync(path.join(attributed, '.gitattributes'), '* text=auto\n');
  assert.throws(() => lib.commitPlugin({ gitDir: remote, pluginDir: attributed, version: pkg.version, source: SOURCE }), /own \.gitattributes/);
});

test('Codex checks the commit out byte for byte with the launcher executable, even where Git converts line endings and ignores modes', { skip: !posix }, t => {
  const dir = scratch(t, hostile), remote = bare(path.join(dir, 'remote.git')), built = plugin(path.join(dir, 'codex'));
  const { commit } = lib.commitPlugin({ gitDir: remote, pluginDir: built, version: pkg.version, source: SOURCE });
  lib.git(['update-ref', `refs/tags/${lib.tagFor(pkg.version)}`, commit], { env: { GIT_DIR: remote } });
  const source = { ...lib.marketplaceSource(pkg.version, commit), url: `file://${remote}` };
  const installed = lib.materialize(source, path.join(dir, 'checkout'), {});
  assert.equal(lib.compareInstalled(installed, built), 7);
  lib.checkLaunchable(installed);
  assert.equal(fs.readFileSync(path.join(installed, 'runtime/mainsequence-run'), 'utf8'), LAUNCHER);
  assert.equal(fs.statSync(path.join(installed, 'runtime/mainsequence-run')).mode & 0o755, 0o755);
  assert.equal(fs.existsSync(path.join(dir, 'checkout', 'README.md')), false);
  // By tag alone, as a source without a sha would be.
  const byRef = lib.materialize({ ...source, sha: undefined }, path.join(dir, 'by-ref'), {});
  assert.equal(lib.compareInstalled(byRef, built), 7);
});

test('without the .gitattributes, such a Git would rewrite the launcher into #!/bin/sh\\r\\n', { skip: !posix }, t => {
  const dir = scratch(t, hostile), remote = bare(path.join(dir, 'remote.git'));
  const at = { env: { GIT_DIR: remote } };
  const blob = lib.git(['hash-object', '-w', '--no-filters', '--stdin'], { ...at, input: LAUNCHER });
  const index = { env: { ...at.env, GIT_INDEX_FILE: path.join(dir, 'index') } };
  lib.git(['update-index', '--add', '--index-info'], { ...index, input: `100755 ${blob}\tplugins/mainsequence/runtime/mainsequence-run\n` });
  const commit = lib.git(['commit-tree', lib.git(['write-tree'], index), '-m', 'no attributes'], at);
  const installed = lib.materialize({ url: `file://${remote}`, path: lib.PLUGIN_PATH, sha: commit }, path.join(dir, 'checkout'), {});
  assert.equal(fs.readFileSync(path.join(installed, 'runtime/mainsequence-run'), 'utf8'), LAUNCHER.replace(/\n/g, '\r\n'));
});

test('a pinned sha must be the commit itself, as Codex checks after checking it out', { skip: !posix }, t => {
  const dir = scratch(t), remote = bare(path.join(dir, 'remote.git')), built = plugin(path.join(dir, 'codex'));
  const { commit } = lib.commitPlugin({ gitDir: remote, pluginDir: built, version: pkg.version, source: SOURCE });
  lib.git(['tag', '-a', '-m', 'annotated', 'plugin/annotated', commit], { env: { GIT_DIR: remote } });
  const tagObject = lib.git(['rev-parse', 'plugin/annotated'], { env: { GIT_DIR: remote } });
  assert.throws(() => lib.materialize({ url: `file://${remote}`, path: lib.PLUGIN_PATH, sha: tagObject }, path.join(dir, 'checkout'), {}), /does not match requested SHA/);
});

test('the marketplace installs from npm or from a pinned Git release tag, never a newer version than the source', () => {
  const marketplace = source => ({ name: 'mainsequence', interface: { displayName: 'MainSequence' },
    plugins: [{ name: 'mainsequence', source, policy: { installation: 'AVAILABLE', authentication: 'ON_USE' }, category: 'Productivity' }] });
  const npm = { source: 'npm', package: pkg.name, version: pkg.version };
  const git = lib.marketplaceSource(pkg.version, 'a'.repeat(40));
  assert.deepEqual(git, { source: 'git-subdir', url: 'https://github.com/mainsequence-sdk/mainsequence-codex-plugin.git', path: 'plugins/mainsequence', ref: `plugin/v${pkg.version}`, sha: 'a'.repeat(40), version: pkg.version });
  assert.equal(lib.checkMarketplace(marketplace(npm), pkg).source, npm);
  assert.equal(lib.checkMarketplace(marketplace(git), pkg).source, git);
  const [major, minor, patch] = pkg.version.split('.').map(Number);
  const newer = `${major}.${minor}.${patch + 1}`;
  for (const [source, message] of [
    [{ ...git, url: 'https://github.com/example/fork.git' }, /this repository/],
    [{ ...git, path: 'plugin' }, /plugins\/mainsequence/],
    [{ ...git, ref: 'main' }, /plugin tag/],
    [{ ...git, sha: 'a'.repeat(12) }, /pinned commit/],
    [(({ sha, ...rest }) => rest)(git), /names url, path, ref, sha and version/],
    [{ ...git, registry: 'https://registry.example.test' }, /names url, path, ref, sha and version/],
    [{ ...git, source: 'url' }, /npm or from the plugin's Git release tag/],
    [{ ...lib.marketplaceSource(newer, 'a'.repeat(40)) }, /newer version/],
    [{ ...npm, version: newer }, /newer version/],
  ]) assert.throws(() => lib.checkMarketplace(marketplace(source), pkg), message, JSON.stringify(source));
});

/** A checkout of this repository's scripts with its own origin, `v<version>` tagged there, and a verified build. */
function release(t) {
  const dir = scratch(t), repo = path.join(dir, 'repo'), origin = bare(path.join(dir, 'origin.git'));
  fs.mkdirSync(repo);
  fs.cpSync(path.join(__dirname, '..', 'scripts'), path.join(repo, 'scripts'), { recursive: true });
  fs.copyFileSync(path.join(__dirname, '..', 'package.json'), path.join(repo, 'package.json'));
  fs.writeFileSync(path.join(repo, '.gitignore'), '/codex/\n/artifacts/\n');
  const git = (...args) => lib.git(args, { cwd: repo });
  git('init', '--quiet', '-b', 'main'); git('add', '-A'); git('commit', '--quiet', '-m', 'source');
  git('remote', 'add', 'origin', origin); git('push', '--quiet', 'origin', 'main');
  git('tag', '-a', '-m', 'release', `v${pkg.version}`); git('push', '--quiet', 'origin', `v${pkg.version}`);
  const built = plugin(path.join(repo, 'codex'));
  // What verify-git-source.cjs records after checking the build.
  const { commit } = lib.commitPlugin({ gitDir: bare(path.join(dir, 'scratch.git')), pluginDir: built, version: pkg.version, source: lib.sourceCommit(repo) });
  fs.mkdirSync(path.join(repo, 'artifacts'));
  fs.writeFileSync(path.join(repo, 'artifacts', 'git-source.json'), JSON.stringify({ version: pkg.version, commit }));
  const publish = () => spawnSync(process.execPath, [path.join(repo, 'scripts', 'publish-git-source.cjs')], { cwd: repo, encoding: 'utf8', env: { ...process.env, GITHUB_STEP_SUMMARY: path.join(dir, 'summary.md') } });
  const tagged = () => spawnSync('git', ['rev-parse', '--verify', '--quiet', `refs/tags/${lib.tagFor(pkg.version)}^{commit}`], { env: { ...process.env, GIT_DIR: origin }, encoding: 'utf8' }).stdout.trim();
  return { dir, repo, origin, built, commit, git, publish, tagged };
}

test('the release pushes the verified commit as plugin/v<version>, once, and a rerun keeps it', { skip: !posix }, t => {
  const r = release(t);
  const first = r.publish();
  assert.equal(first.status, 0, first.stderr);
  assert.equal(r.tagged(), r.commit);
  assert.match(first.stdout, new RegExp(`"sha": "${r.commit}"`));
  assert.match(fs.readFileSync(path.join(r.dir, 'summary.md'), 'utf8'), new RegExp(`\`plugin/v${pkg.version.replace(/\./g, '\\.')}\` names \`${r.commit}\``));
  const again = r.publish();
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /on GitHub already/);
});

test('the release publishes nothing but the verified build of the commit v<version> tags', { skip: !posix }, t => {
  const r = release(t);
  fs.appendFileSync(path.join(r.built, 'dist', 'panel-server.js'), '// changed after the check\n');
  let result = r.publish();
  assert.equal(result.status, 1); assert.match(result.stderr, /not [0-9a-f]{40}, the one release:check verified/);
  fs.writeFileSync(path.join(r.built, 'dist', 'panel-server.js'), '"use strict";\n');
  fs.rmSync(path.join(r.built, 'runtime', 'program.txt'));
  result = r.publish();
  assert.equal(result.status, 1); assert.match(result.stderr, /every platform's program pinned/);
  fs.writeFileSync(path.join(r.built, 'runtime', 'program.txt'), 'sha256 linux-x64 0000\n');
  lib.git(['update-ref', `refs/tags/${lib.tagFor(pkg.version)}`, lib.git(['rev-parse', 'main'], { env: { GIT_DIR: r.origin } })], { env: { GIT_DIR: r.origin } });
  result = r.publish();
  assert.equal(result.status, 1); assert.match(result.stderr, /on GitHub is [0-9a-f]{40}, not [0-9a-f]{40}; publish a new version instead/);
  assert.notEqual(r.tagged(), r.commit, 'a published tag is never moved');
  lib.git(['update-ref', '-d', `refs/tags/${lib.tagFor(pkg.version)}`], { env: { GIT_DIR: r.origin } });
  r.git('commit', '--quiet', '--allow-empty', '-m', 'after the release');
  result = r.publish();
  assert.equal(result.status, 1); assert.match(result.stderr, /Publish from the commit v\S+ tags on GitHub/);
  assert.equal(r.tagged(), '', 'nothing was pushed');
});
