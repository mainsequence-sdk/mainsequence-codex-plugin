// Runs the built plugin's MCP server, prompt hook and runner in this machine's program through the launcher,
// as a machine with no Node.js 22+ would: the program is served from a local folder standing in for the release.
// On Windows the launcher is runtime\mainsequence-run.cmd, started through cmd.exe as Codex starts it.
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const { spawn } = require('node:child_process');
const { currentPlatform, PLATFORMS, archivesFor, programManifest } = require('@dev-mainsequence/devtools/program/build.cjs');
const checkPanel = require('./check-panel-package.cjs');
const pkg = require('../package.json');
const root = path.resolve(__dirname, '..'), name = 'mainsequence-codex', platform = currentPlatform();
// Asynchronous, so the server below keeps answering the launcher's download.
const windows = process.platform === 'win32';
const run = (argv, options, input = '') => windows
  ? spawned(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/s', '/c', `"${argv.map(arg => `"${arg}"`).join(' ')}"`], { ...options, windowsVerbatimArguments: true }, input)
  : spawned('/bin/sh', argv, options, input);
const spawned = (program, args, options, input = '') => new Promise((resolve, reject) => {
  const child = spawn(program, args, options);
  let stdout = '', stderr = '';
  child.stdout.on('data', chunk => { stdout += chunk; }); child.stderr.on('data', chunk => { stderr += chunk; });
  child.on('error', reject); child.on('close', status => resolve({ status, stdout, stderr })); child.stdin.end(input);
});
(async () => {
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'ms-codex-program-'));
  const server = http.createServer();
  try {
    // Under a .codex folder, as Codex installs plugins: the desktop app escapes that dot in skill mentions.
    const release = path.join(work, 'release'), plugin = path.join(work, '.codex', 'plugin'), home = path.join(work, 'home');
    fs.mkdirSync(release); fs.mkdirSync(home);
    // This machine's program stands in for the other platforms' so the manifest is complete.
    const own = path.join(root, 'programs', `${name}-v${pkg.version}-${platform}.${archivesFor(platform)[0]}`);
    for (const other of PLATFORMS) for (const ext of archivesFor(other))
      fs.copyFileSync(other === platform ? path.join(root, 'programs', `${name}-v${pkg.version}-${platform}.${ext}`) : own, path.join(release, `${name}-v${pkg.version}-${other}.${ext}`));
    fs.cpSync(path.join(root, 'codex'), plugin, { recursive: true });
    server.on('request', (request, response) => {
      const file = path.join(release, path.basename(request.url));
      if (fs.existsSync(file)) response.end(fs.readFileSync(file)); else { response.writeHead(404); response.end(); }
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    fs.writeFileSync(path.join(plugin, 'runtime/program.txt'), programManifest({ name, version: pkg.version, url: `http://127.0.0.1:${server.address().port}`, dir: release }));
    const env = windows ? windowsEnvironment(home, plugin) : { PATH: '/usr/bin:/bin', HOME: home, MAINSEQUENCE_NODE: 'program' };
    const launcher = path.join(plugin, 'runtime', windows ? 'mainsequence-run.cmd' : 'mainsequence-run');
    // Download the program first, so the MCP exchange below is timed on the installed program. On Windows
    // mainsequence-run.ps1 does it; the .cmd then finds the program without starting PowerShell.
    const prepared = windows
      ? await spawned(path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
        ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(plugin, 'runtime', 'mainsequence-run.ps1'), '--prepare', path.join(plugin, 'dist', 'panel-server.js')], { cwd: work, env })
      : await run([launcher, '--prepare', path.join(plugin, 'dist/panel-server.js')], { cwd: work, env });
    if (prepared.status !== 0 || !prepared.stdout.startsWith('program ')) throw new Error(`The program was not downloaded: ${prepared.stderr}`);
    await checkPanel(plugin, env);
    const help = await run([launcher, path.join(plugin, 'dist/runner.js'), '--help'], { cwd: work, env });
    if (help.status !== 0 || !/MainSequence developer tooling/.test(help.stdout)) throw new Error(`The runner did not run in the program: ${help.stderr}`);
    const hook = await run([launcher, path.join(plugin, 'dist/runner.js'), '--codex-hook'], { cwd: work, env }, JSON.stringify({ prompt: 'ordinary prompt', cwd: work }));
    if (hook.status !== 0 || hook.stdout !== '') throw new Error(`An ordinary prompt must pass through the hook in the program: ${hook.stderr}${hook.stdout}`);
    // When a chat starts the same hook only gets MainSequence ready; Codex would give anything it printed to the model.
    const started = await run([launcher, path.join(plugin, 'dist/runner.js'), '--codex-hook'], { cwd: work, env }, JSON.stringify({ hook_event_name: 'SessionStart', source: 'startup', cwd: work }));
    if (started.status !== 0 || started.stdout !== '') throw new Error(`The session-start hook must print nothing in the program: ${started.stderr}${started.stdout}`);
    // ms chosen from the desktop app's menu arrives as a skill mention of the installed skill. On Windows the
    // app writes its path with backslashes and escapes a dot that starts a folder name (\\.codex).
    const skill = path.join(plugin, 'skills', 'ms', 'SKILL.md');
    const mention = `[$mainsequence:ms](${windows ? skill.replace(/\\(?=\.)/g, '\\\\') : skill})  --help\n`;
    const menu = await run([launcher, path.join(plugin, 'dist/runner.js'), '--codex-hook'], { cwd: work, env }, JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: mention, cwd: work }));
    let answer; try { answer = JSON.parse(menu.stdout); } catch { /* reported below */ }
    if (menu.status !== 0 || answer?.decision !== 'block' || !/^MainSequence\n/.test(answer.reason)) throw new Error(`ms chosen from the desktop menu must run in the hook, not reach the model. Prompt ${JSON.stringify(mention)} gave: ${menu.stderr}${menu.stdout}`);
    console.log(`${name} ${pkg.version} for ${platform} ran the MCP server, the session-start and prompt hooks and the runner inside the program, with no Node.js on PATH.`);
  } finally {
    server.close();
    // Windows can hold a folder a moment after the processes in it end.
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (error) { if (!windows) throw error; }
  }
})().catch(error => { console.error(error.message); process.exit(1); });

// The Windows variables Codex gives every MCP server; it clears the rest and adds those the server's env_vars name.
const CODEX_WINDOWS_VARIABLES = ['PATH', 'PATHEXT', 'SHELL', 'COMSPEC', 'SYSTEMROOT', 'WINDIR', 'SYSTEMDRIVE', 'USERNAME', 'USERDOMAIN', 'USERPROFILE',
  'HOMEDRIVE', 'HOMEPATH', 'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMW6432', 'PROGRAMDATA', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP', 'TMPDIR', 'POWERSHELL', 'PWSH'];

/** A Windows machine with no Node.js on PATH and its profile in `home`, in exactly the variables Codex gives the plugin's MCP server. */
function windowsEnvironment(home, plugin) {
  const names = [...CODEX_WINDOWS_VARIABLES, ...require(path.join(plugin, '.mcp.json')).mcpServers.mainsequence.env_vars].map(name => name.toUpperCase());
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => names.includes(name.toUpperCase())));
  const roaming = path.join(home, 'AppData', 'Roaming'), local = path.join(home, 'AppData', 'Local'), temp = path.join(local, 'Temp');
  for (const folder of [roaming, temp]) fs.mkdirSync(folder, { recursive: true });
  const set = (name, value) => { for (const key of Object.keys(env)) if (key.toUpperCase() === name) delete env[key]; env[name] = value; };
  set('PATH', path.join(process.env.SystemRoot, 'System32'));
  for (const [name, value] of [['USERPROFILE', home], ['APPDATA', roaming], ['LOCALAPPDATA', local], ['TEMP', temp], ['TMP', temp], ['MAINSEQUENCE_NODE', 'program']]) set(name, value);
  return env;
}
