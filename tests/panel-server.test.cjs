const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const readline = require('node:readline');

test('detached packaged MCP server: tools, immutable UI, validation, no startup requests', async t => {
  const temporary = await fsp.mkdtemp(path.join(os.tmpdir(), 'ms detached panel '));
  t.after(() => fsp.rm(temporary, { recursive: true, force: true }));
  const installed = path.join(temporary, 'plugin'); await fsp.cp(path.resolve('codex'), installed, { recursive: true });
  const mcp = JSON.parse(fs.readFileSync(path.join(installed, '.mcp.json'))).mcpServers.mainsequence;
  assert.equal(mcp.command, './runtime/mainsequence-run'); assert.deepEqual(mcp.args, ['./dist/panel-server.js']);
  assert.ok(mcp.startup_timeout_sec >= 120, 'the first start may download Node.js (about 30 MB)');
  assert.ok(mcp.tool_timeout_sec >= 120, 'cold project MCP calls exceed the host default of 60 s');
  // Codex starts the server with HOME, USER and PATH only; on Linux secret-tool needs the desktop's session bus to read the shared sign-in.
  for (const name of ['DBUS_SESSION_BUS_ADDRESS', 'XDG_RUNTIME_DIR']) assert.ok(mcp.env_vars.includes(name), `${name} must reach the server`);
  // A chosen Node.js and a download mirror reach the launcher the server starts through.
  for (const name of ['MAINSEQUENCE_NODE', 'MAINSEQUENCE_PROGRAM_MIRROR']) assert.ok(mcp.env_vars.includes(name), `${name} must reach the launcher`);
  // Codex gives an MCP server only its own list of Windows variables, which has no processor: without these the
  // Windows launcher cannot tell which program to download.
  for (const name of ['PROCESSOR_ARCHITECTURE', 'PROCESSOR_ARCHITEW6432']) assert.ok(mcp.env_vars.includes(name), `${name} must reach the launcher`);
  // A catalog written by an earlier chat's server, beside the shared CLI state of this HOME.
  const { projectToolName: toolName } = require('@dev-mainsequence/devtools');
  const stateDir = process.platform === 'darwin' ? path.join(temporary, 'Library', 'Application Support', 'MainSequenceCLI') : process.platform === 'win32' ? path.join(temporary, 'MainSequenceCLI') : path.join(temporary, '.config', 'mainsequence');
  const cached = { backend: 'https://backend.example.test', releaseUid: '30000000-0000-4000-8000-000000000001', environmentUid: '10000000-0000-4000-8000-000000000001', environmentName: 'Research', name: 'Metrics',
    tools: [{ name: 'metrics', description: 'Inspect metrics', inputSchema: { type: 'object', properties: { window: { type: 'string' } } }, annotations: { readOnlyHint: true } }] };
  // The shared file also holds another backend's connection (another host on the same machine); a fresh
  // server must list only its own backend's tools, before any refresh has run.
  const elsewhere = { ...cached, backend: 'https://elsewhere.example.test', name: 'Elsewhere' };
  await fsp.mkdir(stateDir, { recursive: true });
  await fsp.writeFile(path.join(stateDir, 'project-tool-catalog.json'), JSON.stringify({ version: 1, updatedAt: new Date().toISOString(), connections: [cached, elsewhere] }));
  const registered = toolName(cached.backend, cached.environmentUid, cached.releaseUid, 'metrics');
  const foreign = toolName(elsewhere.backend, elsewhere.environmentUid, elsewhere.releaseUid, 'metrics');
  // Started as Codex starts it, through the Node launcher; MAINSEQUENCE_NODE keeps the test on this Node, with no download.
  const child = spawn(mcp.command, mcp.args, { cwd: installed, env: { PATH: process.env.PATH, HOME: temporary, APPDATA: temporary, MAINSEQUENCE_NODE: process.execPath, MAINSEQUENCE_CODEX_TOOL_CATALOG: 'off', MAINSEQUENCE_ENDPOINT: cached.backend }, stdio: ['pipe', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  const pending = new Map(); let seq = 0, stderr = '';
  child.stderr.on('data', data => { stderr += data; });
  readline.createInterface({ input: child.stdout }).on('line', line => { const message = JSON.parse(line); const wait = pending.get(message.id); if (wait) { pending.delete(message.id); clearTimeout(wait.timer); wait.resolve(message); } });
  function rpc(method, params = {}) { const id = ++seq; return new Promise((resolve, reject) => { const timer = setTimeout(() => reject(new Error('MCP timeout')), 3000); pending.set(id, { resolve, timer }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); }); }
  const init = await rpc('initialize', { protocolVersion: '2025-11-25', clientInfo: { name: 'test', version: '1' }, capabilities: {} });
  assert.equal(init.result.serverInfo.version, require('../package.json').version);
  assert.equal(init.result.capabilities.tools.listChanged, true);
  assert.match(init.result.instructions, /ms_\* tools/);
  const listed = (await rpc('tools/list')).result.tools;
  // Every context read (including the panel's own startup and refresh) used to point back to the panel.
  const launchers = listed.filter(tool => tool._meta?.ui?.resourceUri);
  assert.deepEqual(launchers.map(tool => tool.name), ['mainsequence_open_panel']);
  assert.equal(listed.find(tool => tool.name === 'mainsequence_open')._meta, undefined);
  assert.equal(launchers[0]._meta['openai/ui'].preferredModelDisplayMode, 'fullscreen');
  assert.deepEqual(launchers[0]._meta['openai/ui'].entrypoints, [{ type: 'global' }, { type: 'thread' }]);
  const launch = (await rpc('tools/call', { name: 'mainsequence_open_panel', arguments: {} })).result;
  assert.deepEqual(launch.structuredContent, { panel: 'MainSequence' }, 'opening the view does not read the account a second time');
  assert.deepEqual(listed.map(tool => tool.name), ['mainsequence_open', 'mainsequence_discover', 'mainsequence_tools', 'mainsequence_stage_message', 'mainsequence_agent_request', 'mainsequence_agent_status', 'mainsequence_submission', 'mainsequence_view', 'mainsequence_connection', 'mainsequence_call_tool','mainsequence_agent_task','mainsequence_workspace','mainsequence_action','mainsequence_operations','mainsequence_settings','mainsequence_agent_prepare', 'mainsequence_onboarding', 'mainsequence_onboarding_step', 'mainsequence_plugin', 'mainsequence_open_panel', registered]);
  // The model reads the onboarding checklist; acting on a step is the person's press in the panel.
  const onboardingRead = listed.find(tool => tool.name === 'mainsequence_onboarding'), onboardingStep = listed.find(tool => tool.name === 'mainsequence_onboarding_step');
  assert.deepEqual([onboardingRead.annotations.readOnlyHint, onboardingRead._meta], [true, undefined]);
  assert.deepEqual(onboardingRead.inputSchema.required, ['contextId']);
  // Codex plans or does only the steps done here, from the tutorial in the step's repository, never from steps it makes up.
  assert.match(onboardingRead.description, /Plan or do a step only when its place is harness/);
  assert.match(onboardingRead.description, /If it is not set up on this computer yet, first set it up with `mainsequence code-repository set-up-locally <repositoryUid>`, which leaves it connected to MainSequence\./);
  assert.match(onboardingRead.description, /follow the tutorial and guidance in that repository \(its AGENTS\.md\) until what completedWhen says, and never make up steps the repository does not have/);
  // Marking a step is app-only, so the model asks the person to do it in the panel.
  assert.match(onboardingRead.description, /when completedWhen says the step is marked done, check that the rest of it holds, then ask the person to mark it done in the MainSequence panel/);
  assert.doesNotMatch(onboardingRead.description, /instructions/);
  assert.deepEqual([onboardingStep.annotations.readOnlyHint, onboardingStep._meta.ui.visibility], [false, ['app']]);
  assert.deepEqual(onboardingStep.inputSchema.properties.action.enum, ['mark_done', 'turn_off', 'turn_on', 'redo', 'open_command_center']);
  assert.ok(listed.slice(0, 3).every(tool => tool.annotations.readOnlyHint));
  assert.equal(listed.some(tool => tool.name === foreign), false, 'another backend\'s cached tools never appear in this server\'s list');
  // Releases, active runs and waiting for a run are reads the model can make without confirmation.
  const releaseReads = ['deployment-release-history', 'deployment-active', 'deployment-wait'];
  const workspaceTool = listed.find(tool => tool.name === 'mainsequence_workspace'), actionTool = listed.find(tool => tool.name === 'mainsequence_action');
  for (const action of releaseReads) assert.ok(workspaceTool.inputSchema.properties.action.enum.includes(action), action);
  assert.equal(releaseReads.some(action => actionTool.inputSchema.properties.action.enum.includes(action)), false, 'never an operation');
  assert.deepEqual(workspaceTool.annotations, { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: true });
  assert.match(workspaceTool.description, /deployment-release-history.*never workflow runs, Jobs or image builds.*deployment-active.*deployment-wait/s);
  assert.match(workspaceTool.description, /at most 120 s per call.*call it again/);
  assert.match(workspaceTool.description, /none of them deploys/);
  // The saved project's tool is a first-class tool with the remote schema, as in Claude Desktop.
  const project = listed.at(-1);
  assert.deepEqual(project.inputSchema, cached.tools[0].inputSchema);
  assert.equal(project.description, 'MainSequence Metrics [Research]: Inspect metrics');
  assert.deepEqual(project.annotations, { openWorldHint: true, readOnlyHint: true });
  const unknownTool = (await rpc('tools/call', { name: 'ms_metrics_0', arguments: {} })).result;
  assert.equal(unknownTool.isError, true); assert.match(unknownTool.structuredContent.error.message, /not a registered MainSequence tool.*mainsequence_open/);
  const badArguments = (await rpc('tools/call', { name: registered, arguments: [] })).result;
  assert.equal(badArguments.structuredContent.error.code, 'INVALID_REQUEST'); assert.match(badArguments.structuredContent.error.message, /JSON object/);
  // Without a session for that backend the call fails before any project request, with the devtools reason.
  const unauthenticated = (await rpc('tools/call', { name: registered, arguments: { window: '7d' } })).result;
  assert.equal(unauthenticated.isError, true);
  assert.ok(['NOT_AUTHENTICATED', 'STORE_UNAVAILABLE', 'STORE_ERROR'].includes(unauthenticated.structuredContent.error.code), JSON.stringify(unauthenticated));
  assert.equal(unauthenticated.content[0].type, 'text'); assert.equal(JSON.parse(unauthenticated.content[0].text).error.code, unauthenticated.structuredContent.error.code);
  const unknownArgument = (await rpc('tools/call', { name: 'mainsequence_view', arguments: { contextId: 'x', environmentUid: 'y', view: 'connections', nonsense: 1 } })).result;
  assert.match(unknownArgument.structuredContent.error.message, /does not accept "nonsense"\. Accepted: contextId, environmentUid, view/);
  const uri = launchers[0]._meta.ui.resourceUri;
  const before = (await rpc('resources/read', { uri })).result.contents[0];
  assert.equal(before.mimeType, 'text/html;profile=mcp-app');
  assert.deepEqual(before._meta.ui.csp, { connectDomains: [], resourceDomains: [] });
  assert.deepEqual(before._meta.ui.availableDisplayModes, ['fullscreen']);
  assert.deepEqual(before._meta['openai/ui'].availableDisplayModes, ['fullscreen']);
  assert.match(before.text, /--color-background-primary/); assert.match(before.text, /"panelId":"[a-f0-9]{64}"/);
  await fsp.appendFile(path.join(installed, 'dist/hosts/panel/panel.html'), '<!-- changed after startup -->');
  assert.equal((await rpc('resources/read', { uri })).result.contents[0].text, before.text);
  assert.equal((await rpc('resources/read', { uri: 'ui://old.html' })).error.code, -32602);
  for (const [name, args] of [['agent-send', {}], ['mainsequence_open', { backend: 'https://unselected.example.test' }], ['mainsequence_discover', { action: 'agent-send' }], ['mainsequence_tools', { contextId: 'unknown', environmentUid: 'bad', releaseUid: 'bad' }]]) {
    const output = (await rpc('tools/call', { name, arguments: args })).result;
    assert.equal(output.isError, true);
  }
  assert.equal((await rpc('tools/call', { name: 'mainsequence_open', arguments: JSON.parse('{"__proto__":"bad"}') })).result.isError, true);
  for (const meta of [undefined, { threadId: 'a', thread_id: 'b' }]) {
    const result = (await rpc('tools/call', { name: 'mainsequence_agent_status', arguments: { action: 'list' }, _meta: meta })).result;
    assert.equal(result.structuredContent.error.code, 'CONVERSATION_REQUIRED');
  }
  assert.equal(listed[4].annotations.readOnlyHint, false);
  assert.deepEqual(listed[4].inputSchema.required, ['action', 'requestId']);
  const missingId = (await rpc('tools/call', { name: 'mainsequence_agent_request', arguments: { action: 'deliver' }, _meta: { threadId: 'chat' } })).result;
  assert.equal(missingId.structuredContent.error.code, 'INVALID_REQUEST');
  assert.equal(listed[5].annotations.readOnlyHint, true);
  assert.deepEqual(listed[6]._meta.ui.visibility, ['app']);
  // Only the person updates the plugin, from the panel; the model never sees the tool.
  assert.deepEqual(listed.find(tool => tool.name === 'mainsequence_plugin')._meta.ui.visibility, ['app']);
  assert.equal(stderr, '');
  assert.equal(fs.existsSync(path.join(installed, 'node_modules')), false);
  // Reproduce Codex's update cleanup while the old server still serves a chat.
  await fsp.rm(installed, {recursive:true,force:true});
  assert.equal((await rpc('resources/read', {uri})).result.contents[0].text, before.text);
  assert.equal((await rpc('tools/list')).result.tools.length, listed.length);
  const settings = (await rpc('tools/call', {name:'mainsequence_settings',arguments:{action:'get'}})).result;
  assert.equal(settings.isError, undefined, JSON.stringify(settings));
  assert.equal(fs.realpathSync(settings.structuredContent.runtime.workingDirectory), fs.realpathSync(temporary));
  assert.equal(settings.structuredContent.runtime.pluginWorkspace, null, 'The package directory is not a user workspace');
  assert.equal(stderr, '');
});
