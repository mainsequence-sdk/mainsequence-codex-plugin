"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createWorkspace = createWorkspace;
const node_crypto_1 = require("node:crypto");
const node_url_1 = require("node:url");
const devtools_1 = require("../vendor/devtools/index.js");
const discovery_1 = require("./discovery.js");
const clientId_1 = require("./clientId.js");
// run-locally is a read here: without a key it only lists what can be started, and no key is accepted.
const READ = new Set(['status', 'resolve', 'sdk-status', 'local-repositories', 'delete-local-preview', 'run-locally', 'deployment-history', 'deployment-run', 'deployment-logs', 'deployment-release-history', 'deployment-active', 'deployment-wait', 'update-sdk', 'install-skills', 'setup-plan', 'organization-project-setup-plan']);
const WRITE = new Set(['setup', 'sync', 'update-sdk', 'update-agents', 'install-skills', 'skills-sync', 'install', 'env-cleanup', 'open-folder', 'build-docker-env', 'delete-local', 'organization-project-setup', 'organization-project-link']);
const ALLOWED = new Set(['root', 'projectType', 'repositoryUid', 'branch', 'baseDir', 'install', 'dryRun', 'organization', 'confirmation', 'projectUid', 'branchUid', 'target', 'commandCenterUrl', 'codeRepositoryBranchUid', 'limit', 'offset', 'runUid', 'kind', 'stepUid', 'cursor', 'releaseUid', 'releaseKind', 'search', 'days', 'timeoutSeconds']);
function createWorkspace(discovery, dependencies = {}) {
    const jobs = new Map();
    const ownerKey = (context) => JSON.stringify([context.backend, context.account, context.conversationId]);
    const publicJob = ({ owner: _, controller: __, ...job }) => job;
    async function execute(action, args, scope, environmentUid, signal, progress) {
        if (dependencies.execute)
            return dependencies.execute(action, args, scope, environmentUid, signal, progress);
        const host = (0, devtools_1.createNodeHost)(progress);
        host.openFolder = async (root) => { if (!await host.openBrowser((0, node_url_1.pathToFileURL)(root).href))
            throw new devtools_1.ToolingError('BROWSER_FAILED', 'The folder could not open.'); };
        const originalSession = (0, devtools_1.createSessionService)(host, { signal, fetch: dependencies.fetch, sessionLock: dependencies.sessionLock, clientId: clientId_1.CLIENT_ID });
        const session = await (0, devtools_1.bindSessionAccount)(originalSession, scope.backend, scope.account);
        const input = { ...args, action, backend: scope.backend, expectedAccount: scope.account, environmentUid };
        let result;
        if (action.startsWith('deployment-'))
            result = await (0, devtools_1.createDeployments)({ host, signal, fetch: dependencies.fetch, sessionLock: dependencies.sessionLock, clientId: clientId_1.CLIENT_ID }).dispatch(input);
        else if (devtools_1.PROJECT_OPERATION_ACTIONS.has(action))
            result = await (0, devtools_1.createProjectOperations)({ host, signal }).dispatch(input);
        // Organization actions bind expectedAccount inside devtools. A scoped session
        // cannot be bound again; legacy project actions still need the scoped wrapper.
        else
            result = await (0, devtools_1.createDevTools)({ host, session: action.startsWith('organization-') ? originalSession : session, signal, fetch: dependencies.fetch, sessionLock: dependencies.sessionLock, clientId: clientId_1.CLIENT_ID }).dispatch({ ...input, ...(action === 'organization-project-setup' ? { instructionsFile: 'AGENTS.md' } : {}) });
        await session.status(scope.backend, true);
        if (action === 'organization-project-setup' && result.data && typeof result.data === 'object') {
            const { claudeUrl: _, ...workspace } = result.data;
            result = { ...result, data: workspace };
        }
        return result;
    }
    async function call(name, args, dispatch, signal, conversationId) {
        if (name === 'mainsequence_settings') {
            if (args.action === 'get')
                return { preferences: await (0, devtools_1.readDesktopPreferences)(), runtime: { pluginWorkspace: null, workingDirectory: process.cwd(), nodeVersion: process.version, platform: process.platform + ' ' + process.arch,
                        capabilities: { folderPicker: false, signedNativeTerminal: false, nativeWorkspaceAttachment: false, folderPath: true } } };
            if (args.action === 'save')
                return { preferences: await (0, devtools_1.writeWorkspacePreferences)({ backend: String(args.backend || ''), baseDir: String(args.baseDir || ''), commandCenterUrl: String(args.commandCenterUrl || '') }) };
            if (!['login', 'logout', 'refresh-token'].includes(String(args.action)))
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'Choose a supported account action.');
            // The normal shared login service owns the browser and private credential persistence.
            return { result: await dispatch({ action: args.action, backend: typeof args.backend === 'string' ? args.backend : undefined }) };
        }
        return discovery.scoped(dispatch, args, async (context, environmentUid) => {
            if (context.conversationId !== conversationId)
                throw new discovery_1.DiscoveryError('CONTEXT_CHANGED', 'Open MainSequence from this chat.');
            if (name === 'mainsequence_operations') {
                const owned = [...jobs.values()].filter(job => job.owner === ownerKey(context));
                if (args.action === 'list')
                    return { operations: owned.map(publicJob) };
                const job = owned.find(job => job.id === args.operationId);
                if (!job)
                    throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'No operation belongs to this account and chat.');
                if (args.action === 'cancel' && job.status === 'running') {
                    job.progress = 'Cancelling…';
                    job.controller.abort();
                }
                else if (args.action !== 'get' && args.action !== 'cancel')
                    throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'Choose list, get or cancel.');
                return { operation: publicJob(job) };
            }
            const action = String(args.action), input = (args.input || {});
            if (!input || Array.isArray(input) || typeof input !== 'object' || Object.keys(input).some(k => !ALLOWED.has(k)))
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'Unsupported workspace arguments.');
            if (name === 'mainsequence_workspace' && action === 'local-context') {
                const prefs = await (0, devtools_1.readDesktopPreferences)();
                const session = await (0, devtools_1.bindSessionAccount)((0, devtools_1.createSessionService)((0, devtools_1.createNodeHost)(), { signal, fetch: dependencies.fetch, sessionLock: dependencies.sessionLock, clientId: clientId_1.CLIENT_ID }), context.backend, context.account);
                const client = new devtools_1.RepositoryClient(session, context.backend), profile = await client.getCurrentUserProfile();
                const repositories = (await client.getCodeRepositories()).map(repo => ({ uid: repo.uid, name: repo.code_repository_name }));
                const organization = (0, devtools_1.safeSlug)(profile.organization || 'default');
                const local = await execute('local-repositories', { baseDir: prefs.baseDir, organization, repositories }, context, environmentUid, signal);
                return { preferences: prefs, organization, local, pluginWorkspace: null };
            }
            if (!(name === 'mainsequence_workspace' ? READ : WRITE).has(action))
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'Unsupported workspace action.');
            if (action.startsWith('organization-project') && (!context.projects.get(environmentUid)?.has(String(input.projectUid))))
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'Choose a project from the current directory.');
            if (name === 'mainsequence_workspace' && ['update-sdk', 'install-skills'].includes(action) && input.dryRun !== true)
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'Preview requires dryRun: true.');
            if (name === 'mainsequence_workspace')
                return { result: await execute(action, input, context, environmentUid, signal) };
            // Accepted operations outlive panel close/native Stop. Cancellation is explicit; never replay a job.
            if ([...jobs.values()].filter(j => j.status === 'running').length >= 8)
                throw new discovery_1.DiscoveryError('PROJECT_BUSY', 'Wait for a running operation to finish.');
            while (jobs.size >= 100) {
                const old = [...jobs.values()].find(j => j.status !== 'running');
                if (!old)
                    break;
                jobs.delete(old.id);
            }
            const job = { id: (0, node_crypto_1.randomUUID)(), action, context: String(input.root || input.projectUid || input.repositoryUid || ''), status: 'running', progress: 'Starting…', startedAt: new Date().toISOString(), owner: ownerKey(context), controller: new AbortController() };
            jobs.set(job.id, job);
            void execute(action, input, context, environmentUid, job.controller.signal, message => { job.progress = message; }).then(result => { job.result = result; job.status = result.status; job.progress = result.summary; }, error => {
                job.status = job.controller.signal.aborted ? 'cancelled' : 'failure';
                job.progress = error instanceof devtools_1.ToolingError ? error.message : 'The operation stopped. Inspect partial changes before retrying.';
                job.result = { schemaVersion: 1, action, status: job.status, summary: job.progress, effects: { state: 'partial-or-uncertain', message: 'Local or remote state may have changed. No automatic retry was attempted.' } };
            });
            return { operation: publicJob(job) };
        });
    }
    return { call };
}
