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
exports.readOrganizationProjectWorkspace = readOrganizationProjectWorkspace;
exports.organizationProjectSetupPlan = organizationProjectSetupPlan;
exports.setupOrganizationProject = setupOrganizationProject;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const models_1 = require("./models.js");
const organizationProjects_1 = require("./organizationProjects.js");
const repositories_1 = require("./repositories.js");
const projects_1 = require("./projects.js");
const repositoryIdentity_1 = require("./repositoryIdentity.js");
const session_1 = require("./session.js");
function workspaceName(name) {
    // Claude displays the folder basename. Keep the actual name, including case and spaces.
    if (!name || name.trim() !== name || /[<>:"/\\|?*\x00-\x1f]/.test(name) || /[. ]$/.test(name)
        || name === '.' || name === '..' || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(name)
        || Buffer.byteLength(name) > 200 || ['repositories', '.mainsequence-project.json'].includes(name.toLowerCase())) {
        throw new models_1.ToolingError('INVALID_REQUEST', 'The project name must be usable as a local folder name. Rename the project before setting it up.');
    }
    return name;
}
async function readManifest(file) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink())
        throw new models_1.ToolingError('INVALID_REQUEST', 'The project workspace manifest must be an ordinary file.');
    try {
        return JSON.parse(await fs.readFile(file, 'utf8'));
    }
    catch {
        throw new models_1.ToolingError('INVALID_REQUEST', 'The project workspace manifest is unreadable.');
    }
}
/** Read prepared membership, not a claim that any running Claude session has attached it. */
async function readOrganizationProjectWorkspace(root) {
    if (!path.isAbsolute(root))
        throw new models_1.ToolingError('INVALID_REQUEST', 'Choose an absolute project workspace folder.');
    root = path.resolve(root);
    await ordinaryDirectory(root);
    const manifest = await readManifest(path.join(root, '.mainsequence-project.json'));
    const container = path.dirname(root);
    const canonical = await readManifest(path.join(container, '.mainsequence-project.json'));
    if (manifest.schemaVersion !== 2 || manifest.status !== 'ready' || manifest.root !== root
        || path.basename(root) !== workspaceName(manifest.name) || JSON.stringify(manifest) !== JSON.stringify(canonical)
        || !Array.isArray(manifest.repositories) || !manifest.repositories.length) {
        throw new models_1.ToolingError('INVALID_REQUEST', 'Set up this project again before opening its workspace.');
    }
    (0, organizationProjects_1.projectUid)(manifest.projectUid);
    (0, organizationProjects_1.projectUid)(manifest.environmentUid);
    (0, session_1.requireBackend)(manifest.backend);
    const paths = new Set(), branches = new Set();
    for (const row of manifest.repositories) {
        (0, organizationProjects_1.projectUid)(row.repositoryUid);
        (0, organizationProjects_1.projectUid)(row.branchUid);
        const relative = typeof row.path === 'string' ? path.relative(path.join(container, 'repositories'), row.path) : '';
        if (!relative || relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)
            || !path.isAbsolute(row.path) || paths.has(row.path) || branches.has(row.branchUid)
            || typeof row.branch !== 'string' || !row.branch || /[\r\n\0]/.test(row.branch)) {
            throw new models_1.ToolingError('INVALID_REQUEST', 'The project repository membership is invalid. Set up this project again.');
        }
        paths.add(row.path);
        branches.add(row.branchUid);
        await ordinaryDirectory(row.path);
        await ordinaryDirectory(path.join(row.path, '.git'));
        if (!await exists(path.join(row.path, '.git')))
            throw new models_1.ToolingError('INVALID_REQUEST', 'A project checkout is missing. Set up this project again.');
    }
    const url = new URL('claude://code/new');
    url.searchParams.set('folder', root);
    return { root, name: manifest.name, backend: manifest.backend, projectUid: manifest.projectUid,
        environmentUid: manifest.environmentUid, repositories: manifest.repositories, claudeUrl: url.href };
}
async function exists(file) { return fs.lstat(file).then(() => true).catch((error) => { if (error.code === 'ENOENT')
    return false; throw error; }); }
async function ordinaryDirectory(directory, create = false) {
    const resolved = path.resolve(directory), parent = path.dirname(resolved);
    if (parent !== resolved)
        await ordinaryDirectory(parent, create);
    const stat = await fs.lstat(resolved).catch((error) => { if (error.code === 'ENOENT')
        return undefined; throw error; });
    if (stat && (!stat.isDirectory() || stat.isSymbolicLink()))
        throw new models_1.ToolingError('INVALID_REQUEST', `Use ordinary directories for the project workspace: ${resolved}`);
    if (!stat && create) {
        await fs.mkdir(resolved).catch((error) => { if (error.code !== 'EEXIST')
            throw error; });
        await ordinaryDirectory(resolved);
    }
}
async function atomicJson(file, value) {
    const temp = `${file}.${(0, node_crypto_1.randomUUID)()}.tmp`;
    try {
        await fs.writeFile(temp, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await fs.rename(temp, file);
    }
    finally {
        await fs.rm(temp, { force: true });
    }
}
async function namedDirectory(parent, name, uid) {
    await ordinaryDirectory(parent);
    const names = await exists(parent) ? (await fs.readdir(parent)).filter(value => value === uid || value.endsWith(`-${uid}`)) : [];
    if (names.length > 1)
        throw new models_1.ToolingError('INVALID_REQUEST', `Multiple workspace folders match ${uid}. Resolve the duplicate folders first.`);
    return path.join(parent, names[0] || `${(0, repositories_1.safeSlug)(name)}-${uid}`);
}
/** The project's container in the older layout described below, when it is still there. */
async function hashedContainer(projectsRoot, container, uid) {
    if (await exists(container) || !await exists(projectsRoot))
        return undefined;
    const found = [];
    for (const entry of await fs.readdir(projectsRoot)) {
        if (!/^[0-9a-f]{16}$/.test(entry))
            continue;
        const parent = path.join(projectsRoot, entry), stat = await fs.lstat(parent);
        if (!stat.isDirectory() || stat.isSymbolicLink())
            continue;
        for (const name of await fs.readdir(parent))
            if (name === uid || name.endsWith(`-${uid}`))
                found.push(path.join(parent, name));
    }
    if (!found.length)
        return undefined;
    if (found.length > 1)
        throw new models_1.ToolingError('INVALID_REQUEST', `Multiple workspace folders match ${uid}. Resolve the duplicate folders first.`);
    const from = found[0];
    await ordinaryDirectory(from);
    if (!await exists(path.join(from, '.mainsequence-project.json')))
        throw new models_1.ToolingError('INVALID_REQUEST', `${from} has no project manifest. Move or remove it before setting up this project.`);
    return from;
}
/**
 * Earlier versions kept each project one level deeper, in a folder named after a hash of the backend address:
 * `organization-projects/<16 hex>/<project>-<uid>`. The UID in the name already keeps projects of different
 * backends apart, so this moves the project's container up beside the others and rewrites the paths its
 * manifests record. Its checkouts are standalone clones (`--dissociate`), so moving them keeps Git intact.
 * The emptied hash folder is removed; anything else in it stays.
 */
async function adoptHashedContainer(projectsRoot, container, uid, backend, state, progress) {
    const from = await hashedContainer(projectsRoot, container, uid);
    if (!from)
        return;
    const manifest = await readManifest(path.join(from, '.mainsequence-project.json'));
    if (manifest.backend !== backend || manifest.projectUid !== uid)
        throw new models_1.ToolingError('INVALID_REQUEST', 'This workspace belongs to another project or backend.');
    const moved = (value) => typeof value === 'string' && (value === from || value.startsWith(from + path.sep)) ? path.join(container, path.relative(from, value)) : value;
    const updated = { ...manifest, ...(typeof manifest.root === 'string' ? { root: moved(manifest.root) } : {}),
        ...(Array.isArray(manifest.repositories) ? { repositories: manifest.repositories.map((row) => ({ ...row, path: moved(row?.path) })) } : {}) };
    progress?.(`Moving the project workspace to ${container}.`);
    state.mutationStarted = true;
    await fs.rename(from, container);
    await atomicJson(path.join(container, '.mainsequence-project.json'), updated);
    if (typeof updated.root === 'string' && await exists(path.join(updated.root, '.mainsequence-project.json'))) {
        const rootManifest = await readManifest(path.join(updated.root, '.mainsequence-project.json'));
        if (JSON.stringify(rootManifest) === JSON.stringify(manifest))
            await atomicJson(path.join(updated.root, '.mainsequence-project.json'), updated);
    }
    await fs.rmdir(path.dirname(from)).catch(() => { });
}
/**
 * The folders a project's setup uses and what is in them, with every check that can refuse it. The plan shows this and
 * setup carries it out. Only `adopt` writes: it moves a container from the older layout, which the plan reads in place.
 */
async function inspectProject(input, options, adopt) {
    const { session, signal, state } = options;
    const backend = (0, session_1.requireBackend)(input.backend), environmentUid = (0, organizationProjects_1.projectUid)(input.environmentUid), uid = (0, organizationProjects_1.projectUid)(input.projectUid);
    const env = (0, projects_1.projectEnvironment)({ backend }, options.env);
    // Apply the same environment to nested Git helpers, including context and .env setup.
    for (const key of Object.keys(env))
        if (key.startsWith('GIT_') && key !== 'GIT_SSH_COMMAND')
            delete env[key];
    const host = { ...options.host, runProcess: spec => options.host.runProcess({ ...spec, env: spec.env ?? env }) };
    if (typeof input.baseDir !== 'string' || !input.baseDir.trim() || /[\r\n\0]/.test(input.baseDir))
        throw new models_1.ToolingError('INVALID_REQUEST', 'Choose a repositories base folder in General.');
    // Resolve the base once (macOS /tmp and home aliases are legitimate). Children must be ordinary directories.
    let base = (0, repositories_1.repositoriesFolder)(input.baseDir);
    if (await exists(base))
        base = await fs.realpath(base);
    const client = new organizationProjects_1.OrganizationProjectClient(session, backend, signal);
    const { project, branches } = await client.getProject(environmentUid, uid);
    const displayName = workspaceName(project.name);
    if (!branches.length)
        throw new models_1.ToolingError('INVALID_REQUEST', 'This project has no accessible branches to set up.');
    if (branches.length !== project.code_repository_branch_uids.length)
        throw new models_1.ToolingError('API_ERROR', 'Project membership changed. Refresh it before setting up locally.');
    const infos = [];
    for (const branch of branches) {
        signal?.throwIfAborted();
        const info = await (0, repositories_1.repositorySetupInfo)(session, backend, branch.code_repository_uid, branch.repository_branch);
        if (info.branch.uid !== branch.uid)
            throw new models_1.ToolingError('API_ERROR', 'The selected project branch identity changed.');
        infos.push(info);
    }
    const org = infos[0].orgSlug;
    if (infos.some(info => info.orgSlug !== org))
        throw new models_1.ToolingError('API_ERROR', 'The project repositories belong to different organizations.');
    // The UID identifies the storage container, never the folder opened/displayed by Claude.
    // Repositories are siblings of the named workspace: /add-dir must register each one,
    // instead of treating nested checkouts as already covered by the working directory.
    const projectsRoot = path.join(base, org, 'organization-projects');
    const container = await namedDirectory(projectsRoot, project.name, uid);
    if (adopt)
        await adoptHashedContainer(projectsRoot, container, uid, backend, state, host.progress);
    // Where the container is now: the plan of a project in the older layout reads it there, before setup moves it.
    const here = await hashedContainer(projectsRoot, container, uid) ?? container;
    const root = path.join(here, displayName);
    const manifestPath = path.join(here, '.mainsequence-project.json');
    await ordinaryDirectory(here);
    let prior;
    if (await exists(manifestPath)) {
        prior = await readManifest(manifestPath);
        if (![1, 2].includes(prior.schemaVersion) || prior.backend !== backend || prior.projectUid !== uid || prior.environmentUid !== environmentUid)
            throw new models_1.ToolingError('INVALID_REQUEST', 'This workspace belongs to another project or backend.');
    }
    else if (await exists(here) && (await fs.readdir(here)).length)
        throw new models_1.ToolingError('INVALID_REQUEST', 'The workspace folder already contains unmanaged files. Choose another base folder.');
    await ordinaryDirectory(root);
    if (await exists(root) && (await fs.readdir(root)).length && prior?.root !== root)
        throw new models_1.ToolingError('INVALID_REQUEST', 'The named workspace folder already contains files. Resolve the folder collision before retrying.');
    const run = async (cwd, args, mutation = false) => {
        signal?.throwIfAborted();
        if (mutation)
            state.mutationStarted = true;
        const result = await host.runProcess({ executable: 'git', args, cwd, env, signal, timeoutMs: 120_000 });
        if (result.cancelled)
            throw new models_1.ToolingError('CANCELLED', 'Project setup was cancelled. Completed checkouts are retained.');
        if (result.exitCode !== 0)
            throw new models_1.ToolingError('PROCESS_FAILED', `Git could not ${args[0]} in ${cwd}. Existing files were preserved; inspect the checkout before retrying.`);
        return result.stdout.trim();
    };
    const repositories = [];
    for (const info of infos) {
        const branch = info.branch;
        const canonical = (0, repositories_1.canonicalRepositoryDir)(base, org, info.repository.uid, info.repository.code_repository_name);
        await ordinaryDirectory(path.dirname(canonical));
        const sourcePath = await (0, repositories_1.findLocalRepository)(base, org, info.repository.uid, info.repository.code_repository_name) ?? canonical;
        const repositoryFolder = await namedDirectory(path.join(here, 'repositories'), info.repository.code_repository_name, info.repository.uid);
        const target = await namedDirectory(repositoryFolder, branch.repository_branch, branch.uid);
        for (const candidate of [sourcePath, target]) {
            await ordinaryDirectory(candidate);
            if (!await exists(candidate))
                continue;
            const gitDir = path.join(candidate, '.git');
            if (!await exists(gitDir) || (await fs.lstat(gitDir)).isSymbolicLink() || !(await fs.lstat(gitDir)).isDirectory())
                throw new models_1.ToolingError('INVALID_REQUEST', 'Project setup requires standalone repository checkouts.');
            const origin = await run(candidate, ['remote', 'get-url', 'origin']);
            if ((0, repositoryIdentity_1.repositorySshKeyIdentity)(origin).identity !== (0, repositoryIdentity_1.repositorySshKeyIdentity)(info.binding.git_ssh_url || '').identity)
                throw new models_1.ToolingError('INVALID_GIT_CONTEXT', `The checkout origin does not match ${info.repository.code_repository_name}.`);
            if (candidate === target && await run(candidate, ['symbolic-ref', '--short', 'HEAD']) !== branch.repository_branch && await run(candidate, ['status', '--porcelain']))
                throw new models_1.ToolingError('INVALID_REQUEST', `Commit or stash changes in ${candidate} before switching its branch.`);
        }
        repositories.push({ repositoryUid: info.repository.uid, branchUid: branch.uid, name: info.repository.code_repository_name, branch: branch.repository_branch, path: target, sourcePath });
    }
    return { backend, environmentUid, uid, env, host, base, project, container, here, root, manifestPath, prior, repositories, run };
}
/**
 * `organization-project-setup-plan`: where setup puts the project, by its full path, and what goes there. Reads only.
 * It names the project's one folder rather than every checkout inside it, and the only folder outside it that setup fills.
 */
async function organizationProjectSetupPlan(input, options) {
    const { project, container, here, prior, repositories, run } = await inspectProject(input, options, false);
    const lines = [];
    for (const row of repositories) {
        const there = await exists(row.path);
        const switches = there && await run(row.path, ['symbolic-ref', '--short', 'HEAD']) !== row.branch;
        lines.push(`${row.name} · ${row.branch}${switches ? ' (switches to this branch)' : prior && !there ? ' (new)' : ''}`);
    }
    const facts = [{ label: 'Folder', value: container }, { label: 'Repositories', value: lines.join('\n') }];
    // Setup also keeps one ordinary copy of each repository, which the project's own clones start from.
    const missing = new Map();
    for (const row of repositories)
        if (!await exists(row.sourcePath))
            missing.set(row.sourcePath, row.name);
    if (missing.size) {
        const all = missing.size === new Set(repositories.map(row => row.sourcePath)).size;
        facts.push({ label: `A shared copy of ${all ? 'each repository' : [...missing.values()].join(', ')} goes in`, value: path.dirname([...missing.keys()][0]) });
    }
    const notes = [prior && 'Your changes in existing folders are kept.', here !== container && `This project moves here from ${here}.`].filter(Boolean);
    return { title: `Set up ${project.name} locally`, folder: container, facts, ...(notes.length ? { note: notes.join(' ') } : {}) };
}
/** Stable, independent branch checkouts. No reset, stash, force checkout, deletion or automatic pull. */
async function setupOrganizationProject(input, options) {
    const { session, signal, state } = options;
    if (input.instructionsFile !== undefined && !['AGENTS.md', 'CLAUDE.md'].includes(input.instructionsFile))
        throw new models_1.ToolingError('INVALID_REQUEST', 'Choose AGENTS.md or CLAUDE.md instructions.');
    const { backend, environmentUid, uid, env, host, base, project, container, root, manifestPath, prior, repositories, run } = await inspectProject(input, options, true);
    // Phase 1: ensure the ordinary repository exists, without switching existing source checkouts.
    for (const row of repositories) {
        if (!await exists(row.sourcePath)) {
            host.progress?.(`Preparing repository ${row.name}.`);
            await (0, projects_1.setupRepository)(host, session, { backend, repositoryUid: row.repositoryUid, branch: row.branch, baseDir: base }, { env, signal, state });
        }
    }
    signal?.throwIfAborted();
    state.mutationStarted = true;
    await ordinaryDirectory(container, true);
    return (0, projects_1.withProjectLock)(container, async () => {
        if (prior?.schemaVersion === 2 && prior.root !== root) {
            const previousRoot = path.join(container, workspaceName(prior.name));
            if (prior.root !== previousRoot)
                throw new models_1.ToolingError('INVALID_REQUEST', 'The previous workspace location is invalid.');
            await ordinaryDirectory(previousRoot);
            if (await exists(previousRoot)) {
                if (await exists(root))
                    throw new models_1.ToolingError('INVALID_REQUEST', 'The renamed workspace folder already exists.');
                await fs.rename(previousRoot, root);
            }
        }
        await ordinaryDirectory(root, true);
        const manifest = { schemaVersion: 2, backend, environmentUid, projectUid: uid, name: project.name, root, repositories, status: 'preparing' };
        // Phase 2: persist the stable Claude workspace before preparing its individual checkouts.
        await atomicJson(manifestPath, manifest);
        await atomicJson(path.join(root, '.mainsequence-project.json'), manifest);
        // Phase 3: each membership gets its own attached branch, including several branches of one repository.
        for (const row of repositories) {
            signal?.throwIfAborted();
            host.progress?.(`Preparing ${row.name} on ${row.branch}.`);
            if (!await exists(row.path)) {
                await (0, projects_1.setupRepository)(host, session, { backend, repositoryUid: row.repositoryUid, branch: row.branch, baseDir: container }, { env, signal, state, destination: row.path, reference: row.sourcePath });
            }
            else {
                const context = await (0, repositories_1.projectContext)(host, row.path, backend, undefined, env, signal);
                await (0, projects_1.withProjectLock)(context.gitCommonDir, async () => {
                    if (context.branch === row.branch)
                        return;
                    if (await run(row.path, ['status', '--porcelain']))
                        throw new models_1.ToolingError('INVALID_REQUEST', `Commit or stash changes in ${row.path} before switching its branch.`);
                    await run(row.path, ['check-ref-format', '--branch', row.branch]);
                    await run(row.path, ['fetch', '--', 'origin', `refs/heads/${row.branch}:refs/remotes/origin/${row.branch}`], true);
                    const local = await host.runProcess({ executable: 'git', args: ['show-ref', '--verify', '--quiet', `refs/heads/${row.branch}`], cwd: row.path, env, signal });
                    if (local.cancelled)
                        throw new models_1.ToolingError('CANCELLED', 'Project setup was cancelled.');
                    if (![0, 1].includes(local.exitCode ?? -1))
                        throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'Could not inspect the local branch.');
                    await run(row.path, local.exitCode === 0 ? ['switch', '--no-guess', '--', row.branch] : ['switch', '--create', row.branch, '--track', `origin/${row.branch}`], true);
                });
            }
            if (await run(row.path, ['symbolic-ref', '--short', 'HEAD']) !== row.branch)
                throw new models_1.ToolingError('INVALID_GIT_CONTEXT', 'The checkout did not select the project branch.');
        }
        const instructionsFile = input.instructionsFile ?? 'CLAUDE.md';
        if (!['AGENTS.md', 'CLAUDE.md'].includes(instructionsFile))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Choose AGENTS.md or CLAUDE.md instructions.');
        const instructions = path.join(root, instructionsFile);
        if (!await exists(instructions)) {
            const legacyInstructions = path.join(container, 'CLAUDE.md');
            const content = instructionsFile === 'CLAUDE.md' && prior?.schemaVersion === 1 && await exists(legacyInstructions)
                ? await fs.readFile(legacyInstructions, 'utf8')
                : '# MainSequence workspace\n\nThe project repositories and their assigned branches are listed in `.mainsequence-project.json`.\nThe MainSequence plugin adds each repository to this Claude session with `/add-dir`.\nWork inside the appropriate repository directory; each checkout has its own Git history and instructions.\n';
            await fs.writeFile(instructions, instructionsFile === 'AGENTS.md' ? content.replace('The MainSequence plugin adds each repository to this Claude session with `/add-dir`.', 'Open the repository paths listed in the manifest in your editor. Grant access to each checkout before working in it.') : content, { flag: 'wx' });
        }
        await atomicJson(manifestPath, { ...manifest, status: 'ready' });
        await atomicJson(path.join(root, '.mainsequence-project.json'), { ...manifest, status: 'ready' });
        const claudeUrl = new URL('claude://code/new');
        claudeUrl.searchParams.set('folder', root);
        return { root, name: project.name, projectUid: uid, environmentUid, repositories, claudeUrl: claudeUrl.href };
    });
}
