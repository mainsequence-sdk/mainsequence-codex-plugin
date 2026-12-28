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
exports.readProjectEnv = readProjectEnv;
exports.resolveBackend = resolveBackend;
exports.readWorkspacePreferences = readWorkspacePreferences;
exports.git = git;
exports.projectContext = projectContext;
exports.detectProjectType = detectProjectType;
exports.listRepositories = listRepositories;
exports.resolveRepository = resolveRepository;
exports.repositorySetupInfo = repositorySetupInfo;
exports.repositoriesFolder = repositoriesFolder;
exports.safeSlug = safeSlug;
exports.localRepositoryRoots = localRepositoryRoots;
exports.canonicalRepositoryDir = canonicalRepositoryDir;
exports.findLocalRepository = findLocalRepository;
// Git identity and canonical layout extracted from the VS Code extension.
const fs = __importStar(require("fs/promises"));
const path = __importStar(require("path"));
const os = __importStar(require("os"));
const models_1 = require("./models.js");
const session_1 = require("./session.js");
const repositoryIdentity_1 = require("./repositoryIdentity.js");
const repositoryClient_1 = require("./repositoryClient.js");
const repositoryModels_1 = require("./repositoryModels.js");
const stateDirectory_1 = require("./stateDirectory.js");
async function readProjectEnv(root) {
    let text;
    try {
        text = await fs.readFile(path.join(root, '.env'), 'utf8');
    }
    catch (error) {
        if (error.code === 'ENOENT')
            return {};
        throw new models_1.ToolingError('INVALID_REQUEST', 'The project .env could not be read.');
    }
    const values = {};
    for (const line of text.split(/\r?\n/)) {
        const match = line.match(/^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
        if (!match)
            continue;
        let value = match[2];
        if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'")))
            value = value.slice(1, -1);
        else
            value = value.replace(/\s+#.*$/, '').trim();
        values[match[1]] = value;
    }
    return values;
}
async function resolveBackend(explicit, root, env = process.env) {
    if (explicit)
        return (0, session_1.requireBackend)(explicit);
    if (env.MAINSEQUENCE_ENDPOINT)
        return (0, session_1.requireBackend)(env.MAINSEQUENCE_ENDPOINT);
    if (root) {
        const projectEnv = await readProjectEnv(root);
        if (projectEnv.MAINSEQUENCE_ENDPOINT)
            return (0, session_1.requireBackend)(projectEnv.MAINSEQUENCE_ENDPOINT);
    }
    return (await readWorkspacePreferences({ env })).backend;
}
/** Resolve non-secret workspace settings without requiring a session or writing configuration. */
async function readWorkspacePreferences(options = {}) {
    const env = options.env ?? process.env, home = options.homeDir ?? os.homedir();
    const directory = (0, stateDirectory_1.mainSequenceStateDirectory)(env, home);
    const config = await fs.readFile(options.configPath ?? path.join(directory, 'config.json'), 'utf8')
        .then(text => JSON.parse(text)).catch(() => ({}));
    const folder = config?.mainsequence_path;
    // `baseDirSaved`: the folder comes from the shared configuration, not the default.
    const baseDirSaved = typeof folder === 'string' && !!folder.trim() && !/[\0\r\n]/.test(folder);
    return { backend: (0, session_1.requireBackend)(env.MAINSEQUENCE_ENDPOINT || (typeof config?.backend_url === 'string' && config.backend_url.trim()) || 'https://api.main-sequence.app'),
        baseDir: baseDirSaved ? repositoriesFolder(folder, home) : path.join(home, 'mainsequence'), baseDirSaved };
}
async function git(host, cwd, args, signal) {
    const result = await host.runProcess({ executable: 'git', args, cwd, signal, timeoutMs: 15_000 });
    if (result.cancelled)
        throw new models_1.ToolingError('CANCELLED', 'The action was cancelled.');
    if (result.exitCode !== 0)
        throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'Git could not resolve the required worktree, attached branch, commit, or origin.');
    return result.stdout.trim();
}
async function projectContext(host, root, backend, projectType, env, signal) {
    let requested;
    try {
        requested = await fs.realpath(path.resolve(root));
    }
    catch {
        throw new models_1.ToolingError('PROJECT_NOT_FOUND', 'The project directory does not exist.');
    }
    const resolved = await fs.realpath(await git(host, requested, ['rev-parse', '--show-toplevel'], signal));
    const relative = path.relative(resolved, requested);
    if (relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
        throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'Git resolved a worktree outside the selected project directory. Check inherited Git environment overrides.');
    const ref = await git(host, resolved, ['symbolic-ref', '--quiet', 'HEAD'], signal);
    if (!ref.startsWith('refs/heads/'))
        throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'An attached Git branch is required.');
    const branch = ref.slice('refs/heads/'.length);
    const commit = (await git(host, resolved, ['rev-parse', '--verify', 'HEAD^{commit}'], signal)).toLowerCase();
    if (!/^[0-9a-f]{40}$/.test(commit))
        throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'A full Git commit SHA is required.');
    let remote;
    try {
        remote = await git(host, resolved, ['config', '--get', `branch.${branch}.remote`], signal);
    }
    catch {
        remote = '';
    }
    if (!remote || remote === '.') {
        const remotes = (await git(host, resolved, ['remote'], signal)).split(/\r?\n/).filter(Boolean);
        remote = remotes.includes('origin') ? 'origin' : remotes.length === 1 ? remotes[0] : '';
    }
    if (!remote)
        throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'The project Git remote is ambiguous.');
    const origin = await git(host, resolved, ['remote', 'get-url', remote], signal);
    let identity;
    try {
        identity = (0, repositoryIdentity_1.repositorySshKeyIdentity)(origin).identity;
    }
    catch {
        throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'The Git origin is not a supported repository URL.');
    }
    const common = await git(host, resolved, ['rev-parse', '--git-common-dir'], signal);
    const backendUrl = await resolveBackend(backend, resolved, env);
    const type = projectType ?? await detectProjectType(resolved);
    return { root: resolved, projectType: type, backend: backendUrl, origin: safeOrigin(origin), repositoryIdentity: identity, branch, ref, commit, gitCommonDir: path.resolve(resolved, common) };
}
function safeOrigin(origin) {
    if (!origin.includes('://'))
        return origin;
    const parsed = new URL(origin);
    parsed.username = '';
    parsed.password = '';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
}
async function detectProjectType(root) {
    const python = await fs.stat(path.join(root, 'pyproject.toml')).then(s => s.isFile()).catch(() => false);
    const node = await fs.readFile(path.join(root, 'package.json'), 'utf8').then(text => {
        const pkg = JSON.parse(text);
        return Boolean(pkg.dependencies?.['@dev-mainsequence/command-center-sdk'] || pkg.devDependencies?.['@dev-mainsequence/command-center-sdk']);
    }).catch(() => false);
    return python === node ? undefined : python ? 'python' : 'vite_react';
}
async function listRepositories(session, backend) {
    const payload = await session.request(backend, 'GET', '/api/v1/code-repositories/');
    const values = Array.isArray(payload) ? payload : payload?.results;
    if (!Array.isArray(values))
        throw new models_1.ToolingError('API_ERROR', 'The backend repository list has an invalid shape.');
    return values.map((value, index) => (0, repositoryModels_1.codeRepositoryFromResponse)(value, `CodeRepository ${index}`));
}
async function resolveRepository(session, context) {
    return new repositoryClient_1.RepositoryClient(session, context.backend).resolveCodeRepositoryGitContext({ repositoryIdentity: context.repositoryIdentity, repositoryBranch: context.branch, commitSha: context.commit });
}
async function repositorySetupInfo(session, backend, uid, branchName) {
    const repository = (0, repositoryModels_1.codeRepositoryFromResponse)(await session.request(backend, 'GET', `/api/v1/code-repositories/${encodeURIComponent(uid)}/`), 'CodeRepository');
    if (repository.uid !== uid)
        throw new models_1.ToolingError('API_ERROR', 'The backend returned another CodeRepository.');
    const summary = repository.branches.find(branch => branch.repository_branch === branchName);
    if (!summary)
        throw new models_1.ToolingError('INVALID_REQUEST', 'The requested branch is not registered for this CodeRepository.');
    const branch = (0, repositoryModels_1.codeRepositoryBranchFromResponse)(await session.request(backend, 'GET', `/api/v1/code-repository-branches/${encodeURIComponent(summary.uid)}/`), 'CodeRepositoryBranch');
    if (branch.uid !== summary.uid || branch.code_repository_uid !== uid || branch.repository_branch !== branchName)
        throw new models_1.ToolingError('API_ERROR', 'The backend returned another repository branch.');
    if (!branch.is_initialized)
        throw new models_1.ToolingError('INVALID_REQUEST', 'This CodeRepositoryBranch has not finished initializing.');
    const bindingUid = branch.github_repository_binding_uid || repository.github_repository_binding_uid;
    if (!bindingUid)
        throw new models_1.ToolingError('API_ERROR', 'This repository has no GitHub binding.');
    const binding = (0, repositoryModels_1.gitHubRepositoryBindingFromResponse)(await session.request(backend, 'GET', `/api/v1/github-repository-bindings/${encodeURIComponent(bindingUid)}/`), 'GitHub binding');
    if (binding.code_repository_uid !== uid || binding.uid !== bindingUid)
        throw new models_1.ToolingError('API_ERROR', 'The GitHub binding belongs to another repository.');
    const profile = await session.request(backend, 'GET', '/api/v1/users/me/');
    const user = profile?.user || profile;
    const organization = user?.organization || profile?.organization || {};
    const orgName = typeof organization === 'string' ? organization : organization.name || organization.slug || organization.uid || 'default';
    return { repository, branch, binding, orgSlug: safeSlug(orgName) };
}
/** The repositories folder as the MainSequence CLI reads it (`normalize_mainsequence_path`), so every
 * tool shares one tree: `~` is the home folder, a bare name such as `mainsequence-dev` is a folder in it,
 * and any other path is an ordinary one. A bare name is never resolved against the working directory,
 * which for a Claude, Codex or VS Code host is whatever folder its session has open. */
function repositoriesFolder(value, home = os.homedir(), label = 'Repositories base folder') {
    const raw = typeof value === 'string' ? value.trim() : '';
    if (!raw || /[\0\r\n]/.test(raw))
        throw new models_1.ToolingError('INVALID_REQUEST', `${label} is required.`);
    if (raw === '~' || raw.startsWith('~/'))
        return path.resolve(home, raw.slice(2));
    if (path.isAbsolute(raw) || raw.startsWith('.') || raw.includes('/') || raw.includes('\\'))
        return path.resolve(raw);
    return path.resolve(home, raw);
}
function safeSlug(value) {
    return String(value || 'code-repository').toLowerCase().replace(/[^a-z0-9-_]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'code-repository';
}
/** The folders of one organization that hold repository checkouts. New ones go in the first,
 * `code-repositories`; `projects` is only read, so a checkout already there is reused, never cloned again. */
function localRepositoryRoots(base, org) {
    const folder = path.join(path.resolve(base), safeSlug(org));
    return [path.join(folder, 'code-repositories'), path.join(folder, 'projects')];
}
function canonicalRepositoryDir(base, org, uid, name) {
    if (!/^[A-Za-z0-9._-]+$/.test(uid) || uid === '.' || uid === '..')
        throw new models_1.ToolingError('INVALID_REQUEST', 'The CodeRepository UID must be a filesystem-safe segment.');
    return path.join(localRepositoryRoots(base, org)[0], `${safeSlug(name)}-${uid}`);
}
/** The checkout of a repository on this computer, by its UID, whatever name it had when it was cloned. */
async function findLocalRepository(base, org, uid, name) {
    const canonical = canonicalRepositoryDir(base, org, uid, name);
    const [current, earlier] = localRepositoryRoots(base, org);
    for (const root of [current, earlier]) {
        const info = await fs.lstat(root).catch((error) => { if (error.code === 'ENOENT')
            return undefined; throw error; });
        if (!info?.isDirectory())
            continue;
        let matches = (await fs.readdir(root)).filter(name => !name.startsWith('.') && name.endsWith(`-${uid}`));
        if (root === earlier) {
            const checkouts = await Promise.all(matches.map(name => fs.lstat(path.join(root, name, '.git')).then(() => true).catch(() => false)));
            matches = matches.filter((_, index) => checkouts[index]);
        }
        const exact = matches.find(name => name === path.basename(canonical));
        if (exact)
            return path.join(root, exact);
        if (matches.length > 1)
            throw new models_1.ToolingError('INVALID_REQUEST', 'Multiple local repositories match this repository UID. Resolve the duplicate folders first.');
        if (matches.length === 1)
            return path.join(root, matches[0]);
    }
    return undefined;
}
