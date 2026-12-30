// Exercise the resource and tool contract from an unpacked package, without account access.
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const path = require('node:path');
module.exports = async function checkPanel(installed, env, { published = false } = {}) {
  // Started from the packaged .mcp.json, as Codex starts it. MAINSEQUENCE_NODE keeps the launcher on this Node
  // unless the caller chooses (MAINSEQUENCE_NODE=program runs the server in the plugin's program).
  // On Windows Codex finds runtime\mainsequence-run.cmd for the command, through PATHEXT, and starts it with cmd.exe.
  const server = require(path.join(installed, '.mcp.json')).mcpServers.mainsequence;
  const options = { cwd: installed, env: { MAINSEQUENCE_NODE: process.execPath, ...env }, stdio: ['pipe', 'pipe', 'pipe'] };
  const child = process.platform === 'win32'
    ? spawn(path.join(process.env.SystemRoot, 'System32', 'cmd.exe'), ['/d', '/s', '/c', `""${path.join(installed, server.command)}.cmd" ${server.args.map(arg => `"${arg}"`).join(' ')}"`], { ...options, windowsVerbatimArguments: true })
    : spawn(server.command, server.args, options);
  let sequence = 0; const pending = new Map();
  const deadline = setTimeout(() => { for (const wait of pending.values()) wait.reject(new Error('Packaged MCP timed out')); child.kill(); }, 10000);
  child.stderr.resume();
  child.once('error', error => { for (const wait of pending.values()) wait.reject(error); });
  readline.createInterface({ input: child.stdout }).on('line', line => { const message = JSON.parse(line); const wait = pending.get(message.id); if (wait) { pending.delete(message.id); message.error ? wait.reject(new Error(message.error.message)) : wait.resolve(message.result); } });
  const rpc = (method, params = {}) => new Promise((resolve, reject) => { const id = ++sequence; pending.set(id, { resolve, reject }); child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'); });
  try {
    await rpc('initialize', { protocolVersion: '2025-11-25', clientInfo: { name: 'package-check', version: '1' }, capabilities: {} });
    const { tools } = await rpc('tools/list');
    // Older published builds linked the panel to the account read itself.
    if ((!published && tools.length !== 20) || !tools.slice(0, 3).every(tool => tool.annotations.readOnlyHint) || tools[4].annotations.readOnlyHint) throw new Error('Expected discovery and durable agent delivery tools');
    const launchers = tools.filter(tool => tool._meta?.ui?.resourceUri);
    if (launchers.length !== 1 || (!published && launchers[0].name !== 'mainsequence_open_panel')) throw new Error('Expected a single dedicated panel launcher');
    const uri = launchers[0]._meta.ui.resourceUri;
    const { contents } = await rpc('resources/read', { uri });
    if (!contents[0].text.includes('const BUILD =') || !contents[0].text.includes('"panelId":')) throw new Error('The panel must contain immutable build metadata');
    if (contents[0].mimeType !== 'text/html;profile=mcp-app') throw new Error('Invalid panel MIME type');
    if (require(path.join(installed, '.mcp.json')).mcpServers.mainsequence.args[0] !== './dist/panel-server.js') throw new Error('MCP must use the bundled server');
  } finally { clearTimeout(deadline); child.kill(); }
};
