/** The Codex plugin's program: its MCP server, prompt hook and runner with Node.js in one executable, for
 * machines with no Node.js 22 or newer (devtools' docs/plugin-programs.md). The launcher names the entry point first. */
import { runProgramRole } from '@dev-mainsequence/devtools';

if (!runProgramRole()) {
  const entry = process.argv.splice(2, 1)[0];
  if (entry === 'panel-server') require('./panel-server');
  else if (entry === 'runner') require('./runner');
  else { process.stderr.write(`MainSequence has no entry point named ${entry}.\n`); process.exitCode = 2; }
}
