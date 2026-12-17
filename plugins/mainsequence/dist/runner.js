#!/usr/bin/env node
"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
// The plugin's own entry point: `--codex-hook` serves the UserPromptSubmit hook from
// stdin; any other invocation is the plain ms-devtools terminal CLI, so this package's
// bin keeps working in a shell.
const devtools_1 = require("./vendor/devtools/index.js");
const codex_1 = require("./hosts/codex.js");
const clientId_1 = require("./hosts/clientId.js");
async function main() {
    const argv = process.argv.slice(2);
    const hook = argv.length === 1 && argv[0] === '--codex-hook';
    const controller = new AbortController();
    const stop = () => controller.abort();
    process.once('SIGINT', stop);
    process.once('SIGTERM', stop);
    // Finish a handled prompt before Codex's 600-second hook limit.
    const timer = hook ? setTimeout(stop, 550_000) : undefined;
    // The Codex hook reports only its final blocking result. Sync is local and needs no backend preflight.
    const tooling = (0, devtools_1.createDevTools)({ host: (0, devtools_1.createNodeHost)(hook || argv.includes('--json') ? undefined : message => process.stderr.write(message + '\n')), signal: controller.signal, clientId: clientId_1.CLIENT_ID });
    try {
        if (hook) {
            let stdin = '';
            for await (const chunk of process.stdin) {
                stdin += chunk;
                if (stdin.length > 1_000_000)
                    throw new devtools_1.ToolingError('INVALID_REQUEST', 'Hook input is too large.');
            }
            let input;
            try {
                input = JSON.parse(stdin);
            }
            catch {
                return;
            }
            const output = await (0, codex_1.handleCodexPrompt)(input, tooling.dispatch);
            if (output)
                process.stdout.write(JSON.stringify(output) + '\n');
            return;
        }
        let result;
        try {
            const parsed = (0, devtools_1.parseArguments)(argv);
            if (parsed.help) {
                process.stdout.write(devtools_1.HELP);
                return;
            }
            result = await tooling.dispatch(parsed.request);
        }
        catch (error) {
            const message = error instanceof devtools_1.ToolingError ? error.message : 'The command could not be parsed.';
            result = { schemaVersion: 1, action: 'invalid', status: 'failure', summary: message, error: { code: 'INVALID_REQUEST', message } };
        }
        process.stdout.write(argv.includes('--json') ? JSON.stringify(result) + '\n' : result.summary + '\n' + (result.data === undefined ? '' : JSON.stringify(result.data, null, 2) + '\n'));
        process.exitCode = result.status === 'success' ? 0 : result.status === 'cancelled' ? 130 : 1;
    }
    finally {
        if (timer)
            clearTimeout(timer);
        process.removeListener('SIGINT', stop);
        process.removeListener('SIGTERM', stop);
    }
}
void main().catch(() => {
    // A handled-hook failure must block, never pass through to model inference.
    if (process.argv.includes('--codex-hook'))
        process.stdout.write(JSON.stringify({ decision: 'block', reason: 'Developer action runner failed.' }) + '\n');
    else {
        process.stderr.write('Developer action runner failed.\n');
        process.exitCode = 1;
    }
});
