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
exports.McpConnections = void 0;
exports.createMcpConnectionCache = createMcpConnectionCache;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const node_crypto_1 = require("node:crypto");
const models_1 = require("./models.js");
const session_1 = require("./session.js");
const mcpTransport_1 = require("./mcpTransport.js");
const stateDirectory_1 = require("./stateDirectory.js");
const projectTools_1 = require("./projectTools.js");
const repositoryModels_1 = require("./repositoryModels.js");
const environments_1 = require("./environments.js");
const accountScope_1 = require("./accountScope.js");
const caches = new WeakMap();
function createMcpConnectionCache() {
    const cache = Object.freeze({ kind: 'mainsequence-mcp-cache' });
    caches.set(cache, new Map());
    return cache;
}
const cacheKey = (backend, uid) => JSON.stringify([backend, uid]);
const savedIdentity = (value) => JSON.stringify([value.backend, value.resource_release_uid, value.mcp_connection]);
function credentialExpiry(token) {
    // This is only a conservative cache lifetime hint; the server verifies the JWT.
    try {
        const exp = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString()).exp;
        return typeof exp === 'number' && Number.isFinite(exp) ? exp * 1000 : 0;
    }
    catch {
        return 0;
    }
}
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function uuid(value) {
    if (typeof value !== 'string' || !UUID.test(value)) {
        throw new models_1.ToolingError('INVALID_REQUEST', 'Select an exact resource release UUID from MCP discovery or saved connections.');
    }
    return value.toLowerCase();
}
/** Optional labels: an absent or malformed value is dropped, never an error. */
function labels(row) {
    const text = (value) => typeof value === 'string' && value.trim() && !/[\r\n\0]/.test(value) ? value.trim() : undefined;
    const name = text(row?.name), display = text(row?.display_name);
    const branch = typeof row?.code_repository_branch_uid === 'string' && UUID.test(row.code_repository_branch_uid) ? row.code_repository_branch_uid.toLowerCase() : undefined;
    return { ...(name ? { name } : {}), ...(display ? { display_name: display } : {}), ...(branch ? { code_repository_branch_uid: branch } : {}) };
}
function endpoint(value, metadata = false) {
    if (typeof value !== 'string')
        throw new models_1.ToolingError('API_ERROR', 'The backend returned no MCP endpoint.');
    let url;
    try {
        url = new URL(value);
    }
    catch {
        throw new models_1.ToolingError('API_ERROR', 'The backend returned an invalid MCP endpoint.');
    }
    if (url.username || url.password || (!metadata && url.search) || url.hash || /[\r\n\0]/.test(value)
        || (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))) {
        throw new models_1.ToolingError('API_ERROR', 'An HTTPS endpoint, or loopback HTTP endpoint for local development, is required.');
    }
    return value;
}
function connection(backend, row) {
    const c = row?.mcp_connection;
    if (!c || c.transport !== 'streamable-http') {
        throw new models_1.ToolingError('API_ERROR', 'The selected release has no active platform MCP connection.');
    }
    const url = endpoint(c.url);
    if (new URL(url).pathname !== '/mcp')
        throw new models_1.ToolingError('API_ERROR', 'The release returned a non-canonical MCP endpoint.');
    const releaseUid = uuid(row.resource_release_uid ?? row.uid), metadataUrl = endpoint(c.resource_metadata_url, true);
    const metadataQuery = new URL(metadataUrl).searchParams;
    if ([...metadataQuery.keys()].some(key => key !== 'resource_release_uid') || metadataQuery.getAll('resource_release_uid').length !== 1
        || metadataQuery.get('resource_release_uid') !== releaseUid)
        throw new models_1.ToolingError('API_ERROR', 'The MCP metadata targets another release.');
    return { backend: (0, session_1.requireBackend)(backend), resource_release_uid: releaseUid, ...labels(row),
        mcp_connection: { url, transport: 'streamable-http', resource_metadata_url: metadataUrl,
            organization_environment_uid: uuid(c.organization_environment_uid),
            ...(typeof c.organization_environment_name === 'string' && c.organization_environment_name.trim() ? { organization_environment_name: c.organization_environment_name.trim() } : {}), active_revision_uid: uuid(c.active_revision_uid) } };
}
function storagePath(env) {
    return path.join((0, stateDirectory_1.mainSequenceStateDirectory)(env), 'mcp-connections.json');
}
/** Only endpoint metadata is persisted. A bounded runtime may reuse an in-memory grant. */
class McpConnections {
    originalSession;
    options;
    file;
    secrets = new Set();
    session;
    checkAccount;
    constructor(originalSession, options = {}) {
        this.originalSession = originalSession;
        this.options = options;
        this.file = options.connectionsPath ?? storagePath(options.env ?? process.env);
        this.session = originalSession;
    }
    sanitize(value) {
        if (typeof value === 'string') {
            for (const secret of this.secrets)
                value = value.split(secret).join('[redacted]');
            return this.session.sanitize?.(value) ?? value;
        }
        if (Array.isArray(value))
            return value.map(item => this.sanitize(item));
        if (value && typeof value === 'object')
            return Object.fromEntries(Object.entries(value).map(([key, item]) => [this.sanitize(key), this.sanitize(item)]));
        return value;
    }
    async read() {
        try {
            const stat = await fs.lstat(this.file);
            if (!stat.isFile() || stat.size > 2_000_000)
                throw new Error('invalid store');
            const rows = JSON.parse(await fs.readFile(this.file, 'utf8'));
            if (!Array.isArray(rows))
                throw new Error('invalid store');
            return rows.map(row => connection(row.backend, row));
        }
        catch (error) {
            if (error.code === 'ENOENT')
                return [];
            throw new models_1.ToolingError('STORE_ERROR', 'Saved MCP connections could not be read. The existing file has been kept.');
        }
    }
    async update(change) {
        this.options.signal?.throwIfAborted();
        await this.checkAccount?.();
        await fs.mkdir(path.dirname(this.file), { recursive: true, mode: 0o700 });
        const lock = this.file + '.lock', temporary = this.file + '.' + (0, node_crypto_1.randomUUID)() + '.tmp';
        let handle;
        try {
            handle = await fs.open(lock, 'wx', 0o600);
        }
        catch {
            throw new models_1.ToolingError('PROJECT_BUSY', 'Another action holds the saved MCP connection lock. After an interrupted action, verify it has stopped before removing ' + lock + '.');
        }
        try {
            await handle.writeFile(JSON.stringify({ pid: process.pid }));
            const rows = change(await this.read());
            this.options.signal?.throwIfAborted();
            const serialized = JSON.stringify(rows, null, 2) + '\n';
            if (Buffer.byteLength(serialized) > 2_000_000)
                throw new models_1.ToolingError('PERSISTENCE_FAILED', 'The saved MCP connections exceed the client limit.');
            await fs.writeFile(temporary, serialized, { flag: 'wx', mode: 0o600 });
            await fs.rename(temporary, this.file);
        }
        catch (error) {
            if (error instanceof models_1.ToolingError)
                throw error;
            throw new models_1.ToolingError('PERSISTENCE_FAILED', 'The MCP connections could not be saved.');
        }
        finally {
            await fs.rm(temporary, { force: true });
            await handle.close();
            await fs.unlink(lock);
        }
    }
    async current(backend, releaseUid) {
        const row = await this.session.request(backend, 'GET', '/api/v1/resource-releases/' + releaseUid + '/');
        const value = connection(backend, row);
        if (value.resource_release_uid !== releaseUid)
            throw new models_1.ToolingError('API_ERROR', 'The backend returned a different release.');
        return value;
    }
    get projectTimeoutMs() { return this.options.projectRequestTimeoutMs ?? projectTools_1.DEFAULT_PROJECT_REQUEST_TIMEOUT_MS; }
    client(value, token, initialized = false) {
        this.secrets.add(token);
        return new mcpTransport_1.McpTransport(async (message, request) => {
            await this.checkAccount?.();
            const result = await (0, mcpTransport_1.sendProjectMcp)(value.mcp_connection.url, token, message, { fetch: this.options.fetch, signal: this.options.signal, timeoutMs: request?.timeoutMs ?? this.projectTimeoutMs });
            await this.checkAccount?.();
            return result;
        }, initialized);
    }
    async open(value) {
        const grant = await this.session.request(value.backend, 'GET', '/api/v1/resource-releases/' + value.resource_release_uid + '/exchange-launch/');
        if (grant?.mode !== 'token' || grant.release_kind !== 'fastapi' || typeof grant.token !== 'string' || !grant.token || /[\r\n]/.test(grant.token)) {
            throw new models_1.ToolingError('API_ERROR', 'The backend returned no usable FastAPI release credential.');
        }
        this.secrets.add(grant.token);
        if (new URL(endpoint(grant.rpc_url)).origin !== new URL(value.mcp_connection.url).origin) {
            throw new models_1.ToolingError('API_ERROR', 'The release credential targets a different endpoint.');
        }
        const client = this.client(value, grant.token);
        await client.initialize();
        return { client, token: grant.token, expiresAt: credentialExpiry(grant.token) };
    }
    /** The release's name and repository from the release directory and its branch. Whatever
     * cannot be read is left out: labels never make a working MCP unavailable. */
    async resolveLabels(value) {
        const found = {};
        const read = async (apiPath) => {
            try {
                return await this.session.request(value.backend, 'GET', apiPath, undefined, true);
            }
            catch {
                this.options.signal?.throwIfAborted();
                return undefined;
            }
        };
        // The release detail carries no name or repository; the directory projection does.
        const page = await read('/api/v1/resource-releases/?search=' + encodeURIComponent(value.resource_release_uid) + '&limit=100');
        const row = Array.isArray(page?.results) ? page.results.find((item) => typeof item?.uid === 'string' && item.uid.toLowerCase() === value.resource_release_uid) : undefined;
        if (row)
            Object.assign(found, labels({ name: row.name, code_repository_branch_uid: row.code_repository_branch_uid }));
        const branchUid = found.code_repository_branch_uid ?? value.code_repository_branch_uid;
        if (branchUid) {
            const branch = await read('/api/v1/code-repository-branches/' + encodeURIComponent(branchUid) + '/');
            try {
                const parsed = (0, repositoryModels_1.codeRepositoryBranchFromResponse)(branch, 'CodeRepositoryBranch response');
                if (parsed.uid.toLowerCase() === branchUid)
                    Object.assign(found, labels({ display_name: parsed.code_repository_name, code_repository_branch_uid: branchUid }));
            }
            catch { /* an unreadable branch leaves the repository name out */ }
        }
        return found;
    }
    labelled(value, found) {
        return connection(value.backend, { ...value, ...found });
    }
    /** Optional discovery labels, deduplicated by branch. Never writes connection metadata. */
    async discoveryNames(rows) {
        const pending = [...new Set(rows.filter(row => !row.display_name).flatMap(row => row.code_repository_branch_uid ? [row.code_repository_branch_uid] : []))];
        const names = new Map();
        await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
            while (pending.length) {
                this.options.signal?.throwIfAborted();
                const uid = pending.shift();
                try {
                    const raw = await this.session.request(rows[0].backend, 'GET', '/api/v1/code-repository-branches/' + uid + '/');
                    const branch = (0, repositoryModels_1.codeRepositoryBranchFromResponse)(raw, 'CodeRepositoryBranch response');
                    if (branch.uid.toLowerCase() === uid)
                        names.set(uid, branch.code_repository_name);
                }
                catch (error) {
                    this.options.signal?.throwIfAborted();
                    if (error instanceof models_1.ToolingError && error.code === 'CANCELLED')
                        throw error;
                    await this.checkAccount?.();
                    // Unavailable optional names must not hide usable endpoints.
                }
            }
        }));
        return rows.map(row => !row.display_name && row.code_repository_branch_uid && names.has(row.code_repository_branch_uid)
            ? this.labelled(row, { display_name: names.get(row.code_repository_branch_uid) }) : row);
    }
    /** Records saved before labels were stored are completed once, when the backend answers. */
    async backfill(rows) {
        const pending = rows.filter(row => !row.display_name);
        if (!pending.length)
            return rows;
        const found = new Map();
        await Promise.all(Array.from({ length: Math.min(4, pending.length) }, async () => {
            while (pending.length) {
                const row = pending.shift();
                const resolved = await this.resolveLabels(row);
                const added = Object.entries(resolved).filter(([key, item]) => item !== row[key]);
                if (added.length)
                    found.set(row.backend + ' ' + row.resource_release_uid, Object.fromEntries(added));
            }
        }));
        if (!found.size)
            return rows;
        const key = (row) => row.backend + ' ' + row.resource_release_uid;
        const merge = (row) => found.has(key(row)) ? this.labelled(row, { ...found.get(key(row)) }) : row;
        try {
            await this.update(all => all.map(merge));
        }
        catch (error) {
            // A held lock or a failed write keeps the listing itself available.
            if (error instanceof models_1.ToolingError && error.code === 'CANCELLED')
                throw error;
            this.options.signal?.throwIfAborted();
        }
        return rows.map(merge);
    }
    async dispatch(request, inputBackend) {
        let callStarted = false, resultData;
        let key, reused = false;
        let retained;
        const cache = this.options.cache ? caches.get(this.options.cache) : undefined;
        try {
            const backend = (0, session_1.requireBackend)(inputBackend);
            this.options.signal?.throwIfAborted();
            if (request.action === 'mcp-catalog' || request.action === 'mcp-tool-call')
                throw new models_1.ToolingError('INVALID_REQUEST', 'mcp-catalog and mcp-tool-call are dispatched by createDevTools(), not by the connection client.');
            let cached, selected;
            if ('releaseUid' in request) {
                key = cacheKey(backend, uuid(request.releaseUid));
                if (cache && request.action === 'mcp-remove')
                    cache.delete(key);
                else if (cache) {
                    for (const [id, item] of cache)
                        if (item.expiresAt <= Date.now())
                            cache.delete(id);
                    selected = await this.originalSession.selectionIdentity?.(backend);
                    cached = cache.get(key);
                    if (cached && (cached.identity !== selected?.key || cached.account !== request.expectedAccount || !['mcp-tools', 'mcp-call'].includes(request.action))) {
                        cache.delete(key);
                        cached = undefined;
                    }
                    if (cached) {
                        const saved = (await this.read()).find(row => row.backend === backend && row.resource_release_uid === request.releaseUid);
                        if (!saved || savedIdentity(saved) !== cached.savedIdentity) {
                            cache.delete(key);
                            cached = undefined;
                        }
                    }
                }
            }
            reused = Boolean(cached);
            if (cached) {
                const identity = cached.identity;
                this.checkAccount = async () => {
                    this.options.signal?.throwIfAborted();
                    if ((await this.originalSession.selectionIdentity?.(backend))?.key !== identity)
                        throw new models_1.ToolingError('AUTH_REJECTED', 'The shared MainSequence login changed. Refresh the current view.');
                };
                await this.checkAccount();
            }
            else {
                this.session = await (0, accountScope_1.bindSessionAccount)(this.originalSession, backend, request.expectedAccount);
                this.checkAccount = request.expectedAccount === undefined ? undefined : (fresh = false) => this.session.status(backend, fresh).then(() => { });
                if (cache && key)
                    selected = await this.originalSession.selectionIdentity?.(backend);
            }
            if (request.action === 'mcp-list' && request.readOnly !== undefined && typeof request.readOnly !== 'boolean'
                || request.action === 'mcp-discover' && request.enrichNames !== undefined && typeof request.enrichNames !== 'boolean') {
                throw new models_1.ToolingError('INVALID_REQUEST', 'Discovery and listing options must be booleans.');
            }
            const environmentUid = request.environmentUid === undefined ? undefined : uuid(request.environmentUid);
            const belongs = (value) => !environmentUid || value.mcp_connection.organization_environment_uid === environmentUid;
            const requireEnvironment = (value) => {
                if (!belongs(value))
                    throw new models_1.ToolingError('INVALID_REQUEST', 'This MCP belongs to a different organization environment. Select that environment first.');
            };
            let data, summary;
            if (request.action === 'mcp-environments') {
                data = await (0, environments_1.listEnvironments)(this.session, backend, this.options.signal);
                summary = 'Organization environments available to your MainSequence account.';
            }
            else if (request.action === 'mcp-discover') {
                if ((request.search !== undefined && typeof request.search !== 'string')
                    || (request.limit !== undefined && (!Number.isInteger(request.limit) || request.limit < 1 || request.limit > 100))
                    || (request.offset !== undefined && (!Number.isInteger(request.offset) || request.offset < 0))) {
                    throw new models_1.ToolingError('INVALID_REQUEST', 'Discovery requires a text search, a limit from 1 to 100, and a nonnegative offset.');
                }
                const client = new mcpTransport_1.McpTransport(message => this.session.request(backend, 'POST', '/mcp', message, true));
                await client.initialize();
                const query = async (offset, limit) => {
                    const output = await client.request('tools/call', { name: 'resource_release.mcp_endpoints',
                        arguments: { ...(request.search !== undefined ? { search: request.search } : {}), limit, offset } });
                    if (output?.isError) {
                        const problem = (0, mcpTransport_1.toolProblem)(output);
                        throw new models_1.ToolingError('API_ERROR', (problem.text ? problem.text + ' ' : '') + `Platform MCP could not list available project endpoints${problem.code ? ` (${problem.code})` : ''}.`);
                    }
                    const page = output?.structuredContent;
                    if (!Number.isInteger(page?.count) || page.count < 0 || !Array.isArray(page?.results))
                        throw new models_1.ToolingError('API_ERROR', 'Platform MCP returned an invalid directory.');
                    return { count: page.count, results: page.results.map((row) => connection(backend, row)) };
                };
                if (!environmentUid)
                    data = await query(request.offset ?? 0, request.limit ?? 100);
                else {
                    // The existing platform MCP has no environment filter. Scan its pages
                    // before paginating the matching releases; never show an incomplete page as complete.
                    const matching = new Map();
                    for (let offset = 0;; offset += 100) {
                        this.options.signal?.throwIfAborted();
                        if (offset >= 10000)
                            throw new models_1.ToolingError('API_ERROR', 'MCP discovery is too large; narrow the search.');
                        const page = await query(offset, 100);
                        for (const value of page.results.filter(belongs))
                            matching.set(value.resource_release_uid, value);
                        if (offset + 100 >= page.count)
                            break;
                    }
                    const values = [...matching.values()], offset = request.offset ?? 0;
                    data = { count: values.length, results: values.slice(offset, offset + (request.limit ?? 100)) };
                }
                if (request.enrichNames) {
                    const page = data;
                    data = { ...page, results: await this.discoveryNames(page.results) };
                }
                summary = 'Available project MCP endpoints; discovery does not save a connection.';
            }
            else if (request.action === 'mcp-list') {
                const saved = (await this.read()).filter(row => row.backend === backend && belongs(row));
                data = request.readOnly ? saved : await this.backfill(saved);
                summary = 'Saved MCP connections for this backend. Availability is checked when used.';
            }
            else {
                const releaseUid = uuid(request.releaseUid);
                if (request.action === 'mcp-remove') {
                    const saved = (await this.read()).find(row => row.backend === backend && row.resource_release_uid === releaseUid);
                    if (saved)
                        requireEnvironment(saved);
                    await this.update(rows => rows.filter(row => !(row.backend === backend && row.resource_release_uid === releaseUid)));
                    data = { resource_release_uid: releaseUid };
                    summary = 'The saved connection was removed.';
                }
                else {
                    let value = cached?.value ?? await this.current(backend, releaseUid);
                    let savedSnapshot = savedIdentity(value);
                    requireEnvironment(value);
                    if (request.action !== 'mcp-add') {
                        const saved = (await this.read()).find(row => row.backend === backend && row.resource_release_uid === releaseUid);
                        if (!saved)
                            throw new models_1.ToolingError('INVALID_REQUEST', 'Add this MCP connection before using it.');
                        if (saved.mcp_connection.url !== value.mcp_connection.url)
                            throw new models_1.ToolingError('INVALID_REQUEST', 'The MCP endpoint changed. Add the release again to confirm its new endpoint.');
                        savedSnapshot = savedIdentity(saved);
                        value = this.labelled(value, labels(saved));
                    }
                    const opened = cached ? { client: this.client(value, cached.token, true), token: cached.token, expiresAt: cached.expiresAt } : await this.open(value);
                    const client = opened.client;
                    // An explicit catalog read always refreshes tools. A following call reuses it.
                    let tools = cached && request.action === 'mcp-call' ? cached.tools : await client.tools();
                    if (cached && request.action === 'mcp-call' && !tools.some(tool => tool.name === request.tool))
                        tools = await client.tools();
                    if (request.action === 'mcp-add') {
                        value = this.labelled(value, await this.resolveLabels(value));
                        await this.update(rows => [...rows.filter(row => !(row.backend === backend && row.resource_release_uid === releaseUid)), value]);
                        data = { connection: value, tools };
                        summary = 'MCP connection verified and saved. Its tools can now be used through the plugin.';
                    }
                    else if (request.action === 'mcp-tools') {
                        data = { connection: value, tools };
                        summary = 'Current tools from the selected MCP.';
                    }
                    else if (request.action === 'mcp-call') {
                        if (typeof request.tool !== 'string' || !tools.some(tool => tool.name === request.tool))
                            throw new models_1.ToolingError('INVALID_REQUEST', 'The selected tool is absent from the current MCP catalog.');
                        if (!request.arguments || typeof request.arguments !== 'object' || Array.isArray(request.arguments))
                            throw new models_1.ToolingError('INVALID_REQUEST', 'Tool arguments must be a JSON object.');
                        this.options.signal?.throwIfAborted();
                        callStarted = true;
                        // A tool that advertises a longer run (`_meta["mainsequence.ai/timeout-seconds/v1"]`) gets it, capped at 300 s.
                        const output = await client.request('tools/call', { name: request.tool, arguments: request.arguments }, { timeoutMs: (0, projectTools_1.projectToolTimeoutMs)(tools.find(tool => tool.name === request.tool), this.projectTimeoutMs) });
                        if (!output || !Array.isArray(output.content))
                            throw new models_1.ToolingError('API_ERROR', 'The MCP tool returned an invalid result.');
                        resultData = output;
                        if (output.isError) {
                            await this.checkAccount?.(!reused);
                            throw new models_1.ToolingError('MCP_TOOL_ERROR', 'The connected MCP tool returned an error. Its original content and structuredContent are included in the result.');
                        }
                        data = output;
                        summary = 'The MCP tool completed.';
                    }
                    else
                        throw new models_1.ToolingError('INVALID_REQUEST', 'Unknown MCP action.');
                    if (cache && key && selected && (await this.originalSession.selectionIdentity?.(backend))?.key === selected.key) {
                        // Check local selection again before retaining a grant; never extend a lease
                        // on a warm call. Unknown/expired credential lifetimes are not cached.
                        // A cold setup may renew the same account while resolving labels or
                        // checking access. The account-bound checks below remain authoritative;
                        // skip retaining an old identity instead of failing an already saved connection.
                        const expiresAt = cached?.expiresAt ?? Math.min(Date.now() + 60_000, opened.expiresAt - 5_000, (selected.expiresAt ?? Infinity) - 5_000);
                        if (expiresAt > Date.now()) {
                            retained = { value, token: opened.token, tools, identity: selected.key, account: request.expectedAccount, expiresAt, savedIdentity: savedSnapshot };
                        }
                    }
                }
            }
            await this.checkAccount?.(!reused);
            if (cache && key && retained && retained.expiresAt > Date.now()) {
                while (cache.size >= 32 && !cache.has(key))
                    cache.delete(cache.keys().next().value);
                cache.set(key, retained);
            }
            return this.sanitize({ schemaVersion: 1, action: request.action, status: 'success', summary, data });
        }
        catch (error) {
            const failure = this.options.signal?.aborted ? new models_1.ToolingError('CANCELLED', 'The MCP action was cancelled.')
                : error instanceof models_1.ToolingError ? error : new models_1.ToolingError('INTERNAL_ERROR', 'The MCP action could not complete.');
            if (cache && key && failure.code !== 'MCP_TOOL_ERROR')
                cache.delete(key);
            return this.sanitize({ schemaVersion: 1, action: request.action, status: failure.code === 'CANCELLED' ? 'cancelled' : 'failure',
                summary: failure.message, error: { code: failure.code, message: failure.message, ...(failure.reason ? { reason: failure.reason } : {}) }, ...(resultData === undefined || ['AUTH_REJECTED', 'NOT_AUTHENTICATED'].includes(failure.code) ? {} : { data: resultData }),
                ...(callStarted ? { effects: { state: 'partial-or-uncertain', message: 'The tool may have changed remote state. No automatic retry was attempted; verify the outcome before repeating it.' } } : {}) });
        }
        finally {
            this.secrets.clear();
        }
    }
}
exports.McpConnections = McpConnections;
