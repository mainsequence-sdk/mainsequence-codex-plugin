// Check the npm archive as Codex installs it: unpacked without lifecycle scripts, with the
// manifest, hooks, skills and bundled runner at the package root and no node_modules. Given a
// folder instead, check that installed plugin: a Git source's checkout (scripts/verify-git-source.cjs),
// which has no package.json, at the version named after it or this package's. `--published` after the
// version marks a build already released: it is checked against its own build-info, even at this version.
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { spawnSync } = require('node:child_process');
const exists = file => fs.stat(file).then(() => true).catch(() => false);
async function main() {
  const pkg = require('../package.json');
  const archive = path.resolve(process.argv[2] || `artifacts/dev-mainsequence-codex-plugin-${pkg.version}.tgz`);
  const folder = (await fs.stat(archive)).isDirectory(), published = process.argv[4] === '--published';
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'ms codex plugin '));
  try {
    const installed = folder ? archive : path.join(temporary, 'installed plugin');
    if (!folder) {
      await fs.mkdir(installed, { recursive: true });
      const unpack = spawnSync('tar', ['-xzf', archive, '-C', installed, '--strip-components=1'], { encoding: 'utf8' });
      if (unpack.status !== 0) throw new Error('Could not unpack the npm artifact.');
    }
    const manifest = JSON.parse(await fs.readFile(path.join(installed, '.codex-plugin/plugin.json'), 'utf8'));
    const metadata = folder ? await folderMetadata(installed, process.argv[3], pkg, published) : JSON.parse(await fs.readFile(path.join(installed, 'package.json'), 'utf8'));
    const info = JSON.parse(await fs.readFile(path.join(installed, 'build-info.json'), 'utf8'));
    if (manifest.name !== 'mainsequence' || manifest.version !== metadata.version || manifest.hooks !== './hooks/hooks.json' || manifest.skills !== './skills/' || manifest.mcpServers !== './.mcp.json') throw new Error('The npm artifact must contain the versioned Codex compatibility manifest.');
    if (info.devtools.version !== metadata.dependencies['@dev-mainsequence/devtools']) throw new Error('build-info must record the pinned devtools version.');
    for (const required of ['.mcp.json', 'runtime/mainsequence-run', 'runtime/mainsequence-run.cmd', 'runtime/mainsequence-run.ps1', 'dist/panel-server.js', 'dist/hosts/discovery.js', 'dist/hosts/panel/panel.html', 'hooks/hooks.json', 'skills/ms/SKILL.md', 'skills/ms/agents/openai.yaml', 'skills/ms/assets/mainsequence-icon.png', 'skills/mainsequence-mcp/SKILL.md', 'assets/mainsequence-icon.svg', 'dist/runner.js', 'dist/hosts/codex.js', 'dist/hosts/codexPresentation.js', 'dist/vendor/devtools/index.js', 'dist/vendor/devtools/shared/mcp.js', 'dist/vendor/devtools/package.json', 'dist/vendor/devtools/LICENSE', 'docs/conversational-mcp.md', 'README.md', 'LICENSE', 'NOTICE']) {
      if (!await exists(path.join(installed, required))) throw new Error('The npm artifact must contain ' + required);
    }
    for (const removed of ['experiments', 'docs/codex-host-probe-results.md', 'docs/codex-desktop-parity-plan.md', 'plugin.json', 'node_modules', 'build', 'codex', 'src', 'dist/vendor/devtools/hosts']) {
      if (await exists(path.join(installed, removed))) throw new Error('The npm artifact must not contain ' + removed);
    }
    const vendored = JSON.parse(await fs.readFile(path.join(installed, 'dist/vendor/devtools/package.json'), 'utf8'));
    if (vendored.version !== info.devtools.version) throw new Error('The vendored devtools version must match build-info.');
    const hooks = JSON.parse(await fs.readFile(path.join(installed, 'hooks/hooks.json'), 'utf8'));
    // Every hook runs the bundled runner through the launcher. The prompt hook is in every release; the session-start
    // hook only in newer ones, which tests/codex.test.cjs requires of this build.
    if (!hooks.hooks.UserPromptSubmit) throw new Error('The plugin must have its prompt hook.');
    for (const event of Object.keys(hooks.hooks)) {
      const hook = hooks.hooks[event]?.[0]?.hooks?.[0];
      if (hook?.command !== '/bin/sh "${PLUGIN_ROOT}/runtime/mainsequence-run" "${PLUGIN_ROOT}/dist/runner.js" --codex-hook'
        || hook.commandWindows !== 'cmd /d /c call "${PLUGIN_ROOT}\\runtime\\mainsequence-run.cmd" "${PLUGIN_ROOT}\\dist\\runner.js" --codex-hook') throw new Error(`The ${event} hook must run the bundled runner through the launcher, on Windows too.`);
    }
    if ((await fs.stat(path.join(installed, 'runtime/mainsequence-run'))).mode % 0o1000 !== 0o755) throw new Error('The npm artifact must keep the launcher executable: Codex runs it directly.');
    const runner = path.join(installed, 'dist/runner.js');
    const env = { PATH: process.env.PATH, HOME: temporary };
    const help = spawnSync(process.execPath, [runner, '--help'], { cwd: temporary, env, encoding: 'utf8' });
    if (help.status !== 0 || !/MainSequence developer tooling/.test(help.stdout)) throw new Error('The bundled runner must print the terminal help: ' + help.stderr);
    const ordinary = spawnSync(process.execPath, [runner, '--codex-hook'], { cwd: temporary, env, input: JSON.stringify({ prompt: 'ordinary prompt', cwd: temporary }), encoding: 'utf8' });
    if (ordinary.status !== 0 || ordinary.stdout !== '') throw new Error('Ordinary prompts must pass through the hook.');
    const started = spawnSync(process.execPath, [runner, '--codex-hook'], { cwd: temporary, env, input: JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: temporary }), encoding: 'utf8' });
    if (started.status !== 0 || started.stdout !== '') throw new Error('The session-start hook must print nothing: Codex gives its output to the model.');
    const mention = `[$mainsequence:ms?label=ms](${path.join(installed, 'skills/ms/SKILL.md')})`;
    const action = spawnSync(process.execPath, [runner, '--codex-hook'], { cwd: temporary, env, input: JSON.stringify({ prompt: mention + ' --help\n', cwd: temporary }), encoding: 'utf8' });
    const output = action.status === 0 ? JSON.parse(action.stdout) : undefined;
    if (output?.decision !== 'block' || !/Get started\n\nSign in\n\/ms login/.test(output.reason)) throw new Error('The installed skill mention must be handled by the bundled runner.');
    const foreign = spawnSync(process.execPath, [runner, '--codex-hook'], { cwd: temporary, env, input: JSON.stringify({ prompt: `[$other:ms](${path.join(temporary, 'skills/ms/SKILL.md')}) --help`, cwd: temporary }), encoding: 'utf8' });
    if (foreign.status !== 0 || foreign.stdout !== '') throw new Error('A mention of another plugin\'s ms skill must pass through.');
    const failure = spawnSync(process.execPath, [runner, 'sync', '--message', 'retired', '--json'], { cwd: temporary, env, encoding: 'utf8' });
    if (failure.status !== 1 || JSON.parse(failure.stdout).error.code !== 'INVALID_REQUEST') throw new Error('The terminal CLI must keep working through this package.');
    await require('./check-panel-package.cjs')(installed, env, { published });
    console.log(`Codex plugin ${manifest.name} ${manifest.version} installs from ${folder ? 'its Git source' : 'the npm archive'} with devtools ${info.devtools.version} bundled; the MCP panel, hook and terminal CLI run without node_modules.`);
  } finally { await fs.rm(temporary, { recursive: true, force: true }); }
}
// This package's version and devtools pin, or, for another version or a published build, the devtools its build-info names.
async function folderMetadata(installed, version, pkg, published) {
  if (!version || (version === pkg.version && !published)) return pkg;
  const info = JSON.parse(await fs.readFile(path.join(installed, 'build-info.json'), 'utf8'));
  return { version, dependencies: { '@dev-mainsequence/devtools': info.devtools.version } };
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
