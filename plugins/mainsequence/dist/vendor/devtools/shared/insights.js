"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.INSIGHTS_SECTION_TITLE = exports.INSIGHTS_ACTIONS = void 0;
exports.isInsightsAction = isInsightsAction;
exports.insightsPreferencePath = insightsPreferencePath;
exports.readInsightsPreference = readInsightsPreference;
exports.writeInsightsPreference = writeInsightsPreference;
exports.findInsightsProject = findInsightsProject;
exports.insightsInstruction = insightsInstruction;
exports.insightsContext = insightsContext;
exports.validateInsightsRequest = validateInsightsRequest;
exports.runInsightsAction = runInsightsAction;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const models_1 = require("./models.js");
const stateDirectory_1 = require("./stateDirectory.js");
const insightsSkill_1 = require("./insightsSkill.js");
/**
 * Main Sequence insights: a mode a person turns on so that their code assistant says, at the end
 * of an answer, which installed skills it read, which Main Sequence pieces it used and why.
 *
 * Devtools owns the three things every host shares: the person's choice (one file in the shared
 * state directory, so turning the mode on in one host turns it on in the others), the detection
 * of a Main Sequence project (the skills its libraries copied under `.agents/skills/`), and the
 * words a host gives the model while the mode is on. A host only decides how those words reach
 * its model. Nothing here reads a session or makes a network request.
 */
exports.INSIGHTS_ACTIONS = ['insights'];
function isInsightsAction(action) {
    return typeof action === 'string' && exports.INSIGHTS_ACTIONS.includes(action);
}
/** The section's title, so that a host can recognise or style it. */
exports.INSIGHTS_SECTION_TITLE = 'Main Sequence insights';
const MAX_SOURCES = 12;
const NAMESPACE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
// A pin file is project content that ends up in the model's instructions: only plain names,
// versions and command lines pass, and anything else is left out.
const LIBRARY = /^@?[A-Za-z0-9][A-Za-z0-9._/-]{0,99}$/;
const VERSION = /^[A-Za-z0-9][A-Za-z0-9.+!_-]{0,39}$/;
const COMMAND = /^[A-Za-z0-9][A-Za-z0-9 ._/=:@-]{0,119}$/;
/** Libraries whose installed package devtools can recognise when their skills were never copied. */
const LIBRARIES = [
    { namespace: 'mainsequence', library: 'mainsequence', python: 'mainsequence', refreshCommand: 'mainsequence code-repository update-agent-skills' },
    { namespace: 'metatables', library: 'mainsequence-metatable', python: 'metatables', refreshCommand: 'metatables copy-metatables-skills' },
    { namespace: 'ms_tau_sdk', library: 'ms-tau-sdk', python: 'ms_tau_sdk', refreshCommand: 'ms-tau skills sync --path .' },
    { namespace: 'ms_markets', library: 'ms-markets', python: 'msm', refreshCommand: 'msm copy-msm-skills --path .' },
    { namespace: 'command-center', library: '@dev-mainsequence/command-center-sdk', node: '@dev-mainsequence/command-center-sdk', refreshCommand: 'command-center-sdk skills install' },
];
/** The skills the platform publishes carry their own kind of pin: an owner and no library. */
const PLATFORM = { library: 'the Main Sequence platform', refreshCommand: 'mainsequence code-repository update-platform-skills --path .' };
function insightsPreferencePath(options = {}) {
    return options.file ?? path.join((0, stateDirectory_1.mainSequenceStateDirectory)(options.env, options.homeDir), 'insights.json');
}
/** The person's choice; off until they turn it on. A file that cannot be read safely is reported, not guessed. */
async function readInsightsPreference(options = {}) {
    const file = insightsPreferencePath(options);
    try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size > 10_000)
            throw new Error();
        const value = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.enabled !== 'boolean')
            throw new Error();
        return { enabled: value.enabled };
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return { enabled: false };
        throw new models_1.ToolingError('STORE_ERROR', 'The Main Sequence insights setting could not be read. Turn the mode on or off again to replace it.');
    }
}
/** Saves the choice for every host on this machine, replacing the file whole. */
async function writeInsightsPreference(enabled, options = {}) {
    if (typeof enabled !== 'boolean')
        throw new models_1.ToolingError('INVALID_REQUEST', 'Insights are turned on or off.');
    const file = insightsPreferencePath(options), temporary = `${file}.${(0, node_crypto_1.randomUUID)()}.tmp`;
    try {
        await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
        await fs.writeFile(temporary, JSON.stringify({ schema: 1, enabled }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
    }
    catch {
        throw new models_1.ToolingError('PERSISTENCE_FAILED', 'The Main Sequence insights setting could not be saved.');
    }
    finally {
        await fs.rm(temporary, { force: true }).catch(() => undefined);
    }
    return { enabled };
}
async function isDirectory(target) {
    return fs.stat(target).then(stat => stat.isDirectory(), () => false);
}
async function exists(target) {
    return fs.lstat(target).then(() => true, () => false);
}
/** `key=value` lines, as the libraries write them. Unknown keys and unsafe values are ignored. */
async function readPin(directory) {
    const pin = { library: null, version: null, refreshCommand: null };
    try {
        const file = path.join(directory, 'PINNED_FROM.txt'), stat = await fs.lstat(file);
        if (!stat.isFile() || stat.size > 100_000)
            return pin;
        for (const line of (await fs.readFile(file, 'utf8')).split(/\r?\n/)) {
            const at = line.indexOf('=');
            if (at < 1)
                continue;
            const key = line.slice(0, at), value = line.slice(at + 1).trim();
            if (key === 'library_name' && LIBRARY.test(value))
                pin.library = value;
            else if (key === 'owner' && value === 'platform') {
                pin.library ??= PLATFORM.library;
                pin.refreshCommand ??= PLATFORM.refreshCommand;
            }
            else if (key === 'pinned_version' && VERSION.test(value))
                pin.version = value;
            else if (key === 'command' && COMMAND.test(value))
                pin.refreshCommand = value;
        }
    }
    catch { /* a folder without a readable pin is the project's own guidance */ }
    return pin;
}
async function installedLibraries(root) {
    const found = new Set(), packages = [path.join(root, '.venv', 'Lib', 'site-packages')];
    for (const name of await fs.readdir(path.join(root, '.venv', 'lib')).catch(() => [])) {
        if (/^python\d/.test(name))
            packages.push(path.join(root, '.venv', 'lib', name, 'site-packages'));
    }
    for (const library of LIBRARIES) {
        if (library.node && await isDirectory(path.join(root, 'node_modules', ...library.node.split('/'))))
            found.add(library.namespace);
        for (const directory of library.python ? packages : [])
            if (await isDirectory(path.join(directory, library.python)))
                found.add(library.namespace);
    }
    return found;
}
/**
 * What makes a folder a Main Sequence project for this mode: skills a library copied under
 * `.agents/skills/` (each with its `PINNED_FROM.txt`), or a known library installed in the
 * project's `.venv` whose skills were never copied. The search starts at `root` and goes up to
 * the checkout's own folder, never above it. Null when neither is found.
 */
async function findInsightsProject(root) {
    if (typeof root !== 'string' || !root.trim() || root.includes('\0'))
        return null;
    let base = path.resolve(root), found = '';
    for (let level = 0, current = base; level < 24; level++) {
        if (await isDirectory(path.join(current, '.agents', 'skills'))) {
            found = current;
            break;
        }
        const parent = path.dirname(current);
        // A checkout (a `.git` folder, or a worktree's `.git` file) is the project: its parents are other people's folders.
        if (await exists(path.join(current, '.git'))) {
            found = current;
            break;
        }
        if (parent === current)
            break;
        current = parent;
    }
    if (found)
        base = found;
    const skills = path.join(base, '.agents', 'skills'), sources = [];
    const names = (await fs.readdir(skills, { withFileTypes: true }).catch(() => []))
        .filter(entry => entry.isDirectory() && NAMESPACE.test(entry.name)).map(entry => entry.name).sort();
    for (const namespace of names.slice(0, MAX_SOURCES))
        sources.push({ namespace, ...await readPin(path.join(skills, namespace)) });
    const installed = await installedLibraries(base);
    const missing = LIBRARIES.filter(library => installed.has(library.namespace) && !names.includes(library.namespace))
        .map(({ namespace, library, refreshCommand }) => ({ namespace, library, refreshCommand }));
    // The project's own guidance alone says nothing about Main Sequence.
    if (!sources.some(source => source.library) && !missing.length)
        return null;
    return { root: base, sources, missing };
}
/**
 * The words a host gives its model for one turn while the mode is on. They are short on purpose:
 * a host repeats them with every prompt, and the `mainsequence-insights` skill holds the rest.
 * They bind only the reply to a prompt that carries them, so a host that stops sending them has
 * turned the mode off without another message. `brief` is the reminder for a conversation that
 * already carries the full words: a host that knows it sent them once can repeat only that.
 */
function insightsInstruction(project, options = {}) {
    if (options.brief) {
        return `${exports.INSIGHTS_SECTION_TITLE} mode is on: end a reply that used Main Sequence or followed an installed skill with the "${exports.INSIGHTS_SECTION_TITLE}" section `
            + `(the skills you really read, what you used, why it is built this way, good to know), as the ${insightsSkill_1.INSIGHTS_SKILL_NAME} skill describes. `
            + 'A later message without this line means the mode is off.';
    }
    const sources = project.sources.map(source => `- ${source.namespace}: ${source.library
        ? `copied from ${source.library}${source.version ? ' ' + source.version : ''}` : "this project's own guidance"}`);
    const missing = project.missing.map(item => `- ${item.library} is installed, but its skills are not in .agents/skills/${item.namespace}/. `
        + `Say so when the work needs them. Its own command copies them: ${item.refreshCommand}. Run it only when the person asks.`);
    return [
        `${exports.INSIGHTS_SECTION_TITLE} mode is on: the person wants to see what happens behind the scenes, and may be new to Main Sequence and not a software engineer.`,
        `When your reply chooses, creates, changes, runs or recommends something of Main Sequence (a Job, schedule, API, Agent, table, migration, release, secret, access rule and the like), or follows a rule from an installed skill, end it with a section titled "${exports.INSIGHTS_SECTION_TITLE}", six lines at most, in plain language:`,
        '- Skills I read: only the skills you really opened for this reply, each with the library it came from; "none" when you opened none.',
        '- What I used: each piece by its product name, with one sentence saying what it is the first time it appears.',
        "- Why it is built this way: the need it answers, the alternative you did not choose, and whether the platform requires it or it is this project's convention.",
        '- Good to know: what the person will see, or has to do, because of it.',
        'Leave the section out when the reply touched nothing of Main Sequence, and never invent a reason.',
        `The ${insightsSkill_1.INSIGHTS_SKILL_NAME} skill has the wording: read it before the first such section.`,
        'These lines apply to the reply to the message that carries them. A later message without them means the mode is off.',
        ...(sources.length ? ['Skills in this project, under .agents/skills/:', ...sources] : []),
        ...missing,
    ].join('\n');
}
/**
 * The fast path for a host's prompt hook: the instruction when the mode is on and `root` is a
 * Main Sequence project, else null. It never throws; a setting that cannot be read adds nothing.
 */
async function insightsContext(root, options = {}) {
    try {
        if (!(await readInsightsPreference(options)).enabled)
            return null;
        const project = await findInsightsProject(root);
        return project ? insightsInstruction(project, { brief: options.brief }) : null;
    }
    catch {
        return null;
    }
}
function validateInsightsRequest(request) {
    if (request.backend !== undefined && typeof request.backend !== 'string')
        throw new models_1.ToolingError('INVALID_REQUEST', 'Backend must be a URL string.');
    if (request.mode !== undefined && request.mode !== 'on' && request.mode !== 'off')
        throw new models_1.ToolingError('INVALID_REQUEST', 'Insights are turned on or off.');
    if (request.root !== undefined && (typeof request.root !== 'string' || !request.root.trim() || request.root.includes('\0')))
        throw new models_1.ToolingError('INVALID_REQUEST', 'The project folder must be a path.');
}
function projectSummary(project, enabled, asked) {
    if (!asked)
        return '';
    if (!project)
        return ' This folder is not a Main Sequence project, so nothing is added here.';
    const libraries = project.sources.filter(source => source.library).map(source => `${source.library}${source.version ? ' ' + source.version : ''}`);
    const missing = project.missing.length ? ` Installed without their skills: ${project.missing.map(item => item.library).join(', ')}.` : '';
    return ` ${libraries.length ? `This folder has skills from ${libraries.join(', ')}.` : 'This folder has no library skills yet.'}${missing}${enabled ? '' : ' Turn insights on to see them explained.'}`;
}
/** Turns the mode on or off when asked, then reports it and what it adds in the request's folder. */
async function runInsightsAction(request, options = {}) {
    const { enabled } = request.mode ? await writeInsightsPreference(request.mode === 'on', options) : await readInsightsPreference(options);
    const project = request.root ? await findInsightsProject(request.root) : null;
    const state = enabled
        ? `${exports.INSIGHTS_SECTION_TITLE} are on: in a Main Sequence project, answers end with a short section naming the skills and platform pieces used and why.`
        : `${exports.INSIGHTS_SECTION_TITLE} are off.`;
    return { status: 'success', summary: state + projectSummary(project, enabled, request.root !== undefined),
        data: { enabled, file: insightsPreferencePath(options), project, instruction: enabled && project ? insightsInstruction(project) : null } };
}
