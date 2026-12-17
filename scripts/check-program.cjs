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
    const release = path.join(work, 'release'), plugin = path.join(work, 'plugin'), home = path.join(work, 'home');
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
    const env = windows ? windowsEnvironment(home) : { PATH: '/usr/bin:/bin', HOME: home, MAINSEQUENCE_NODE: 'program' };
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
    console.log(`${name} ${pkg.version} for ${platform} ran the MCP server, the prompt hook and the runner inside the program, with no Node.js on PATH.`);
  } finally {
    server.close();
    // Windows can hold a folder a moment after the processes in it end.
    try { fs.rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 }); } catch (error) { if (!windows) throw error; }
  }
})().catch(error => { console.error(error.message); process.exit(1); });

/** A Windows machine with no Node.js on PATH: the variables Codex gives an MCP server, its profile in `home`. */
function windowsEnvironment(home) {
  const system = process.env.SystemRoot, roaming = path.join(home, 'AppData', 'Roaming'), local = path.join(home, 'AppData', 'Local'), temp = path.join(local, 'Temp');
  for (const folder of [roaming, temp]) fs.mkdirSync(folder, { recursive: true });
  return { SystemRoot: system, PATH: path.join(system, 'System32'), PATHEXT: process.env.PATHEXT, ComSpec: process.env.ComSpec, USERPROFILE: home,
    APPDATA: roaming, LOCALAPPDATA: local, TEMP: temp, TMP: temp, PROCESSOR_ARCHITECTURE: process.env.PROCESSOR_ARCHITECTURE, MAINSEQUENCE_NODE: 'program' };
}
