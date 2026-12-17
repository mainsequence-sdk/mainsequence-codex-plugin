"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.handleCodexPrompt = handleCodexPrompt;
const devtools_1 = require("../vendor/devtools/index.js");
const codexPresentation_1 = require("./codexPresentation.js");
const node_path_1 = __importDefault(require("node:path"));
const node_fs_1 = require("node:fs");
/** The desktop slash menu serializes the selected entry as a linked skill mention. On Windows
 * its path has backslashes, and the app escapes a dot that starts a folder name:
 * `[$mainsequence:ms](C:\Users\name\\.codex\plugins\…\skills\ms\SKILL.md)`. */
function commandArguments(prompt) {
    const literal = /^[ \t]*\/ms(?=\s|$)/.exec(prompt);
    if (literal)
        return prompt.slice(literal[0].length);
    const mention = /^[ \t]*\[\$(?:mainsequence:)?ms(?:\?[^\]\r\n]*)?\]\(([^\r\n]+?[\\/]skills[\\/]ms[\\/]SKILL\.md)\)(?=\s|$)/.exec(prompt);
    if (!mention)
        return;
    // Only our installed skill may trigger our runner, including when other plugins
    // register an entry named ms. The path is data and is never executed.
    const ownSkill = node_path_1.default.join((0, devtools_1.pluginRoot)(node_path_1.default.resolve(__dirname, '../..')), 'skills/ms/SKILL.md');
    try {
        if ((0, node_fs_1.realpathSync)(mention[1]) !== (0, node_fs_1.realpathSync)(ownSkill))
            return;
    }
    catch {
        return;
    }
    return prompt.slice(mention[0].length);
}
async function handleCodexPrompt(input, dispatch) {
    if (!input || typeof input !== 'object')
        return;
    const event = input;
    if (event.hook_event_name && event.hook_event_name !== 'UserPromptSubmit')
        return;
    if (typeof event.prompt !== 'string')
        return;
    // The desktop composer terminates submitted text with a newline. Remove only
    // trailing layout whitespace; embedded newlines still fail command validation.
    const args = commandArguments(event.prompt.replace(/[ \t\r\n]+$/, ''));
    if (args === undefined)
        return;
    let result;
    let json = false;
    try {
        const argv = (0, devtools_1.tokenizeCommand)(args);
        json = argv.includes('--json');
        const parsed = (0, devtools_1.parseArguments)(argv, event.cwd || process.cwd());
        json = parsed.json;
        result = parsed.help
            ? { schemaVersion: 1, action: 'help', status: 'success', summary: (0, codexPresentation_1.codexHelp)(argv) }
            : await dispatch(parsed.request);
    }
    catch (error) {
        const message = error instanceof devtools_1.ToolingError ? error.message : 'The explicit developer action could not be parsed.';
        result = { schemaVersion: 1, action: 'invalid', status: 'failure', summary: message, error: { code: 'INVALID_REQUEST', message } };
    }
    // Block on successes AND failures. Never feed a handled action back as model context.
    const message = json ? JSON.stringify(result) : (0, codexPresentation_1.displayCodexResult)(result);
    return { decision: 'block', reason: message };
}
