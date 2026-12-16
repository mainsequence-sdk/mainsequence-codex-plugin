const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const readline = require('node:readline');
const { spawn } = require('node:child_process');
const { saveSession, readSession, mainSequenceStateDirectory } = require('@dev-mainsequence/devtools');
const { fixtureBackend } = require('./helpers.cjs');
const { fileStore } = require('./fixture-machine.cjs');

// The built plugin signs in as itself. Its processes run on a fixture machine
// (tests/fixture-machine.cjs): a file credential store and a browser that approves at once.
const CLIENT_ID = 'mainsequence-codex-plugin';
const artifact = path.resolve(__dirname, '../codex/dist');
const preload = path.join(__dirname, 'fixture-machine.cjs');

async function machine(t) {
  const home = await fs.mkdtemp(path.join(os.tmpdir(), 'ms codex client id '));
  t.after(() => fs.rm(home, { recursive: true, force: true }));
  const backend = await fixtureBackend(t);
  const store = path.join(home, 'store.json'), browser = path.join(home, 'browser.txt');
  const env = { PATH: process.env.PATH, HOME: home, USERPROFILE: home, APPDATA: home, MAINSEQUENCE_ENDPOINT: backend.backend,
    MAINSEQUENCE_CODEX_TOOL_CATALOG: 'off', FIXTURE_STORE: store, FIXTURE_BROWSER: browser };
  const opened = async () => (await fs.readFile(browser, 'utf8').catch(() => '')).split('\n').filter(Boolean).map(href => new URL(href));
  const exchanges = () => backend.calls.filter(call => call.path === '/auth/cli/token/');
  /** A `/ms` prompt through the plugin's Codex hook, as Codex runs it. */
  function ms(command) {
    return new Promise((resolve, reject) => {
      const child = spawn(process.execPath, ['--require', preload, path.join(artifact, 'runner.js'), '--codex-hook'], { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
      let stdout = '', stderr = '';
      child.stdout.on('data', data => { stdout += data; }); child.stderr.on('data', data => { stderr += data; });
      child.on('error', reject);
      child.on('close', code => code === 0 && stdout ? resolve(JSON.parse(stdout).reason) : reject(new Error(`hook exited ${code}: ${stderr}`)));
      child.stdin.end(JSON.stringify({ hook_event_name: 'UserPromptSubmit', prompt: `/ms ${command}`, cwd: home }));
    });
  }
  /** The plugin's MCP server, as Codex starts it for a chat. */
  function panel() {
    const child = spawn(process.execPath, ['--require', preload, path.join(artifact, 'panel-server.js')], { cwd: home, env, stdio: ['pipe', 'pipe', 'pipe'] });
    t.after(() => child.kill());
    const pending = new Map(); let seq = 0;
    readline.createInterface({ input: child.stdout }).on('line', line => { const message = JSON.parse(line); pending.get(message.id)?.(message); pending.delete(message.id); });
    const rpc = (method, params = {}) => new Promise(resolve => { const id = ++seq; pending.set(id, resolve); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
    const call = async (name, args) => (await rpc('tools/call', { name, arguments: args })).result.structuredContent;
    return { rpc, call };
  }
  return { home, backend, store, opened, exchanges, ms, panel };
}

test('every devtools session and dispatcher the plugin builds names the plugin\'s client id', async () => {
  assert.equal(require('../build/hosts/clientId').CLIENT_ID, CLIENT_ID);
  const root = path.resolve(__dirname, '..'), calls = [];
  async function walk(directory) {
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isDirectory()) { await walk(file); continue; }
      if (!file.endsWith('.ts')) continue;
      const source = await fs.readFile(file, 'utf8');
      for (const match of source.matchAll(/\b(?:createDevTools|createSessionService|createDeployments|createAgentAssets)\(/g)) {
        let depth = 1, end = match.index + match[0].length;
        while (depth && end < source.length) { const c = source[end++]; depth += c === '(' ? 1 : c === ')' ? -1 : 0; }
        calls.push({ file: path.relative(root, file), text: source.slice(match.index, end) });
      }
    }
  }
  await walk(path.join(root, 'src'));
  assert.ok(calls.length >= 9, `found ${calls.length} calls`);
  for (const call of calls) assert.match(call.text, /\bclientId\s*:\s*CLIENT_ID\b/, `${call.file}: ${call.text.slice(0, 100)}`);
});

test('a sign-in from the panel or /ms login sends the plugin\'s client id in the authorize URL and the token exchange', { timeout: 30000 }, async t => {
  const { backend, opened, exchanges, ms, panel } = await machine(t);
  const server = panel();
  await server.rpc('initialize', { protocolVersion: '2025-11-25', clientInfo: { name: 'test', version: '1' }, capabilities: {} });
  // Settings → Sign in with browser.
  const login = await server.call('mainsequence_settings', { action: 'login', backend: backend.backend });
  assert.equal(login.result.status, 'success', JSON.stringify(login));
  assert.equal(login.result.data.username, 'Zoë');
  // From chat.
  assert.match(await ms(`login --backend ${backend.backend}`), /^MainSequence · Sign in\n\nSigned in as Zoë\n/);
  const urls = await opened();
  assert.equal(urls.length, 2);
  for (const url of urls) {
    assert.equal(url.origin + url.pathname, `${backend.backend}/auth/cli/authorize/`);
    assert.equal(url.searchParams.get('client_id'), CLIENT_ID);
  }
  assert.deepEqual(exchanges().map(call => call.body.client_id), [CLIENT_ID, CLIENT_ID]);
});

test('on a machine signed in from another tool, Codex asks for one sign-in of its own, then uses the shared session', { timeout: 30000 }, async t => {
  const { home, backend, store, opened, exchanges, ms, panel } = await machine(t);
  // Another MainSequence tool signed in on this machine.
  saveSession(fileStore(store), backend.backend, { username: 'Zoë', access: 'fixture-access-1', refresh: 'fixture-refresh-0' });
  const status = JSON.parse(await ms(`auth-status --backend ${backend.backend} --json`));
  assert.equal(status.status, 'success');
  assert.equal(status.data.authenticated, false);
  assert.equal(status.data.clientSignInRequired, true);
  assert.equal(status.data.username, 'Zoë');
  // The account says so and offers the sign-in, without claiming the session ended.
  assert.equal(await ms(`auth-status --backend ${backend.backend}`), `MainSequence · Check your login\n\nNot signed in from Codex yet\nSign in once: /ms login. The MainSequence tools already signed in stay signed in.\nBackend: ${backend.backend}`);
  const refused = await ms(`repositories --backend ${backend.backend}`);
  assert.match(refused, /^MainSequence · List code repositories · Failed\n\nThis tool has not signed in to .+ yet\. Sign in once from it; the MainSequence tools already signed in on this machine stay signed in\.\n\nSign in again: \/ms login$/);
  // The panel shows the account signed out, which offers Sign in with browser, and reads nothing.
  const server = panel();
  await server.rpc('initialize', { protocolVersion: '2025-11-25', clientInfo: { name: 'test', version: '1' }, capabilities: {} });
  const before = await server.call('mainsequence_open', {});
  assert.equal(before.account.authenticated, false);
  assert.equal(before.contextId, null);
  assert.equal(before.issue, null);
  assert.deepEqual(backend.calls, [], 'no request is made with the other tool\'s sign-in, and nothing is revoked');
  // A refused request never signs the other tools out: their saved session is untouched.
  assert.deepEqual(readSession(fileStore(store), backend.backend), { username: 'Zoë', access: 'fixture-access-1', refresh: 'fixture-refresh-0' });

  assert.match(await ms(`login --backend ${backend.backend}`), /^MainSequence · Sign in\n\nSigned in as Zoë\n/);
  assert.equal((await opened())[0].searchParams.get('client_id'), CLIENT_ID);
  assert.deepEqual(exchanges().map(call => call.body.client_id), [CLIENT_ID]);
  assert.ok(backend.calls.some(call => call.path === '/auth/cli/revoke/' && call.body.refresh === 'fixture-refresh-0'), 'the replaced session is signed out');
  const signIns = JSON.parse(await fs.readFile(path.join(mainSequenceStateDirectory({ APPDATA: home }, home), 'client-sign-ins.json'), 'utf8'));
  assert.deepEqual(signIns.backends[backend.backend], { username: 'Zoë', clients: [CLIENT_ID] });

  // Later runs, in new processes, use the shared session without another sign-in.
  const checked = JSON.parse(await ms(`auth-status --backend ${backend.backend} --check --json`));
  assert.equal(checked.data.authenticated, true);
  assert.equal(checked.data.clientSignInRequired, undefined);
  assert.match(await ms(`repositories --backend ${backend.backend}`), /^MainSequence · List code repositories\n\n1 code repository\n\n1\. Shared\n/);
  const after = await server.call('mainsequence_open', {});
  assert.equal(after.account.authenticated, true);
  assert.equal(after.account.username, 'Zoë');
  assert.equal((await opened()).length, 1, 'one sign-in from Codex');
});
