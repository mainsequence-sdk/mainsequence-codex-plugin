"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.CODEX_CATALOG_URL = exports.CODEX_PLUGIN_ID = exports.CODEX_MARKETPLACE = void 0;
exports.compareVersions = compareVersions;
exports.updateStatus = updateStatus;
exports.createPluginUpdate = createPluginUpdate;
const promises_1 = require("node:fs/promises");
const node_path_1 = __importDefault(require("node:path"));
const devtools_1 = require("../vendor/devtools/index.js");
const discovery_1 = require("./discovery.js");
/** The running plugin's version against the published catalog, and Codex's own plugin commands. */
exports.CODEX_MARKETPLACE = 'mainsequence';
exports.CODEX_PLUGIN_ID = `mainsequence@${exports.CODEX_MARKETPLACE}`;
/** What `codex plugin add` installs from: the marketplace catalog on this repository's default branch. */
exports.CODEX_CATALOG_URL = 'https://raw.githubusercontent.com/mainsequence-sdk/mainsequence-codex-plugin/main/.agents/plugins/marketplace.json';
const VERSION = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const CODEX = /^codex(?:\.exe)?$/;
const CATALOG_LIMIT = 256_000;
// One check serves every panel this chat opens for a while; Check for updates reads again.
const CHECK_TTL_MS = 30 * 60_000;
const split = (value) => {
    const dash = value.indexOf('-');
    return [(dash < 0 ? value : value.slice(0, dash)).split('.').map(Number), dash < 0 ? '' : value.slice(dash + 1)];
};
/** Orders x.y.z versions; a prerelease sorts before its release. Anything else compares equal. */
function compareVersions(a, b) {
    if (!VERSION.test(a) || !VERSION.test(b))
        return 0;
    const [coreA, preA] = split(a), [coreB, preB] = split(b);
    for (let i = 0; i < 3; i++)
        if (coreA[i] !== coreB[i])
            return coreA[i] > coreB[i] ? 1 : -1;
    if (preA === preB)
        return 0;
    if (!preA || !preB)
        return preA ? -1 : 1;
    return Math.sign(preA.localeCompare(preB, 'en', { numeric: true }));
}
/** Where the plugin stands: an update to install, one installed that needs a new chat, or neither. */
function updateStatus(running, installed, latest) {
    if (!VERSION.test(running))
        return 'unknown';
    const newest = installed && compareVersions(installed, running) > 0 ? installed : running;
    if (latest && compareVersions(latest, newest) > 0)
        return 'update_available';
    if (newest !== running)
        return 'restart_required';
    return latest ? 'current' : 'unknown';
}
function createPluginUpdate(options) {
    const host = options.host ?? (0, devtools_1.createNodeHost)();
    const env = { ...process.env, ...options.env };
    const now = options.now ?? Date.now;
    let checked;
    async function parentExecutable(signal) {
        if (process.platform === 'linux')
            return (0, promises_1.readlink)(`/proc/${process.ppid}/exe`).catch(() => undefined);
        if (process.platform !== 'darwin')
            return undefined;
        const result = await host.runProcess({ executable: '/bin/ps', args: ['-o', 'comm=', '-p', String(process.ppid)], cwd: '/', signal, timeoutMs: 5_000 });
        return result.exitCode === 0 ? result.stdout.trim() || undefined : undefined;
    }
    /** Codex itself: the process that started this server. Nothing else named codex on PATH is run. */
    async function codex(signal) {
        const candidate = await (options.parentExecutable ?? (() => parentExecutable(signal)))();
        if (typeof candidate !== 'string' || !node_path_1.default.isAbsolute(candidate) || !CODEX.test(node_path_1.default.basename(candidate)))
            return undefined;
        return await (0, promises_1.stat)(candidate).then(item => item.isFile(), () => false) ? candidate : undefined;
    }
    async function run(executable, args, signal, timeoutMs) {
        const result = await host.runProcess({ executable, args, cwd: env.HOME || '/', env, signal, timeoutMs });
        if (result.cancelled)
            throw new discovery_1.DiscoveryError('CANCELLED', 'The action was cancelled.');
        return result;
    }
    /** The copy Codex loads in the next chat; it can be newer than the running one. */
    async function installed(executable, signal) {
        const result = await run(executable, ['plugin', 'list', '--json'], signal, 20_000);
        if (result.exitCode !== 0)
            return undefined;
        let list;
        try {
            list = JSON.parse(result.stdout);
        }
        catch {
            return undefined;
        }
        const row = Array.isArray(list?.installed) ? list.installed.find(item => item?.pluginId === exports.CODEX_PLUGIN_ID) : undefined;
        return typeof row?.version === 'string' && VERSION.test(row.version) ? row.version : undefined;
    }
    async function latest(signal) {
        const response = await (options.fetch ?? fetch)(exports.CODEX_CATALOG_URL, { signal: AbortSignal.any([AbortSignal.timeout(10_000), signal]), headers: { accept: 'application/json' } });
        const text = response.ok ? await response.text() : '';
        if (!text || text.length > CATALOG_LIMIT)
            throw new Error('catalog');
        const plugins = JSON.parse(text)?.plugins;
        const source = Array.isArray(plugins) ? plugins.find(item => item?.name === 'mainsequence')?.source : undefined;
        // An npm or Git source names its version; a Git source's ref is also that version's plugin/v<version> tag.
        const version = typeof source?.version === 'string' ? source.version : /^plugin\/v(.+)$/.exec(typeof source?.ref === 'string' ? source.ref : '')?.[1];
        if (typeof version !== 'string' || !VERSION.test(version))
            throw new Error('catalog');
        return version;
    }
    async function version(recheck, signal) {
        if (!recheck && checked && now() - checked.at < CHECK_TTL_MS)
            return checked.data;
        const executable = await codex(signal);
        const [current, newest] = await Promise.all([executable ? installed(executable, signal) : undefined, latest(signal).catch(() => {
                if (signal.aborted)
                    throw new discovery_1.DiscoveryError('CANCELLED', 'The action was cancelled.');
                return null;
            })]);
        const data = { running: options.version, installed: current ?? null, latest: newest, status: updateStatus(options.version, current ?? null, newest),
            updateSupported: Boolean(current), ...(newest ? {} : { catalogError: 'The MainSequence plugin catalog could not be reached.' }) };
        if (newest)
            checked = { at: now(), data };
        return data;
    }
    async function update(signal) {
        const executable = await codex(signal);
        const before = executable ? await installed(executable, signal) : undefined;
        if (!executable || !before)
            throw new discovery_1.DiscoveryError('UNSUPPORTED_ACTION', `Codex's plugin commands are not available to this chat, or MainSequence was not installed from the ${exports.CODEX_MARKETPLACE} marketplace.`);
        checked = undefined;
        if ((await run(executable, ['plugin', 'marketplace', 'upgrade', exports.CODEX_MARKETPLACE], signal, 90_000)).exitCode !== 0) {
            throw new discovery_1.DiscoveryError('PROCESS_FAILED', `Codex could not refresh the ${exports.CODEX_MARKETPLACE} marketplace.`);
        }
        if ((await run(executable, ['plugin', 'add', exports.CODEX_PLUGIN_ID], signal, 150_000)).exitCode !== 0)
            throw new discovery_1.DiscoveryError('PROCESS_FAILED', 'Codex could not install the MainSequence update.');
        const after = await installed(executable, signal);
        if (!after)
            throw new discovery_1.DiscoveryError('PROCESS_FAILED', 'Codex installed the update but did not report the installed version.');
        return { running: options.version, previous: before, installed: after, status: updateStatus(options.version, after, null) === 'restart_required' ? 'restart_required' : 'current' };
    }
    return {
        async call(args, signal) {
            if (args.recheck !== undefined && typeof args.recheck !== 'boolean')
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'recheck must be a boolean.');
            if (args.action === 'version')
                return version(args.recheck === true, signal);
            if (args.action === 'update')
                return update(signal);
            throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'mainsequence_plugin action must be "version" or "update".');
        },
    };
}
