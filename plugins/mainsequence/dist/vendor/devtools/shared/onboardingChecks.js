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
exports.checkRepositorySetup = checkRepositorySetup;
exports.runOnboardingCheck = runOnboardingCheck;
const fs = __importStar(require("fs/promises"));
const models_1 = require("./models.js");
const repositories_1 = require("./repositories.js");
const repositoryIdentity_1 = require("./repositoryIdentity.js");
const session_1 = require("./session.js");
const settled = (step) => step.turnedOff || step.status === 'done';
/** The repository of the step: the one the platform names by UID, else the only one with exactly its name. */
async function findRepository(session, backend, step) {
    const matches = (await (0, repositories_1.listRepositories)(session, backend)).filter(repository => step.repositoryUid ? repository.uid === step.repositoryUid : repository.code_repository_name === step.repositoryName);
    return matches.length === 1 ? matches[0] : null;
}
/** Whether the folder is a copy of the repository: its Git origin, not its name, says so. */
async function copyAt(host, root, identity, backend, env, signal) {
    try {
        const context = await (0, repositories_1.projectContext)(host, root, backend, undefined, env, signal);
        return context.repositoryIdentity === identity ? context : null;
    }
    catch (error) {
        if (error instanceof models_1.ToolingError && ['PROJECT_NOT_FOUND', 'INVALID_GIT_CONTEXT'].includes(error.code))
            return null;
        throw error;
    }
}
async function checkRepositorySetup(step, input, options) {
    const { host, session, env, signal } = options, name = step.repositoryName;
    const items = [
        { key: 'repository', label: 'Repository on Main Sequence', done: false, detail: null },
        { key: 'copy', label: 'Copy on this computer', done: false, detail: null },
        { key: 'connection', label: 'Copy connected to Main Sequence', done: false, detail: null },
    ];
    const [repositoryItem, copyItem, connectionItem] = items;
    const answer = (extra = {}) => ({ stepKey: step.key, items, passed: items.every(item => item.done), marked: false,
        repositoryUid: null, repositoryName: name, root: null, setup: null, connect: false, ...extra });
    if (!name && !step.repositoryUid) {
        repositoryItem.detail = 'The platform names no repository for this step yet.';
        return answer();
    }
    const repository = await findRepository(session, input.backend, step);
    if (!repository) {
        repositoryItem.detail = `${name || 'The repository'} is not in your organization yet. Create it in Command Center${name ? ' with exactly this name' : ''}.`;
        return answer();
    }
    const found = { repositoryUid: repository.uid, repositoryName: repository.code_repository_name };
    const names = repository.branches.map(branch => branch.repository_branch), branch = names.includes('main') ? 'main' : names[0];
    if (!branch) {
        repositoryItem.detail = 'It has no branch on Main Sequence yet.';
        return answer(found);
    }
    let info;
    try {
        info = await (0, repositories_1.repositorySetupInfo)(session, input.backend, repository.uid, branch);
    }
    catch (error) {
        // Still being created: the person waits, and nothing failed.
        if (!(error instanceof models_1.ToolingError) || error.code !== 'INVALID_REQUEST')
            throw error;
        repositoryItem.detail = error.message;
        return answer(found);
    }
    if (!info.binding.git_ssh_url) {
        repositoryItem.detail = 'It is not linked to GitHub yet.';
        return answer(found);
    }
    repositoryItem.done = true;
    const identity = (0, repositoryIdentity_1.repositorySshKeyIdentity)(info.binding.git_ssh_url).identity;
    // Where setup looks too: a checkout already in either repositories folder is used, never cloned again.
    const base = (0, repositories_1.repositoriesFolder)(input.baseDir), place = [base, info.orgSlug, repository.uid, repository.code_repository_name];
    const destination = await (0, repositories_1.findLocalRepository)(...place) ?? (0, repositories_1.canonicalRepositoryDir)(...place);
    // The folder the host knows comes first: a copy anywhere on this computer counts.
    let copy = null;
    for (const root of [input.copy, destination])
        if (root && !copy)
            copy = await copyAt(host, root, identity, input.backend, env, signal);
    if (!copy) {
        const taken = await fs.lstat(destination).then(() => true).catch((error) => { if (error.code === 'ENOENT')
            return false; throw error; });
        if (taken)
            copyItem.detail = `${destination} exists and is not a working copy of this repository. Move it away, then set the repository up.`;
        return answer({ ...found, setup: taken ? null : { branch, destination } });
    }
    copyItem.done = true;
    const endpoint = (await (0, repositories_1.readProjectEnv)(copy.root)).MAINSEQUENCE_ENDPOINT;
    const connected = (() => { try {
        return !!endpoint && (0, session_1.requireBackend)(endpoint) === input.backend;
    }
    catch {
        return false;
    } })();
    if (!connected)
        connectionItem.detail = 'This copy does not name your Main Sequence address yet.';
    else if (!names.includes(copy.branch))
        connectionItem.detail = `Its branch ${copy.branch} is not on Main Sequence.`;
    else
        connectionItem.done = true;
    return answer({ ...found, root: copy.root, connect: !connected });
}
/**
 * `onboarding-check`: reads the checklist and checks the step here. Once every check passes the step is
 * marked done, unless `mark` is false, as after the person chose to do it again.
 */
async function runOnboardingCheck(request, client, options) {
    const checklist = await client.read();
    const step = checklist.steps.find(item => item.key === request.stepKey);
    // Settled meanwhile, or not one devtools can see: there is nothing to check.
    if (!step?.localCheck || settled(step))
        return { checklist, check: null, stale: !step };
    const check = await checkRepositorySetup(step, { backend: client.backend, baseDir: request.baseDir, copy: request.copy }, options);
    if (!check.passed || request.mark === false || !step.actions.some(item => item.action === 'mark_done'))
        return { checklist, check, stale: false };
    const marked = await client.act(step.key, 'mark_done');
    return { checklist: marked.checklist, check: { ...check, marked: !marked.stale }, stale: marked.stale };
}
