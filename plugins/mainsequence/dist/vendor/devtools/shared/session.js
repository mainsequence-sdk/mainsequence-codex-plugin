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
exports.MachineSessionService = void 0;
exports.requireBackend = requireBackend;
exports.createSessionService = createSessionService;
// Extracted from ms-vscode-extension/src/api.ts and authSession.ts (0.1.45).
// Host-independent machine mode; the VS Code legacy fallback stays with that host.
const crypto = __importStar(require("crypto"));
const mcpTransport_1 = require("./mcpTransport.js");
const http = __importStar(require("http"));
const config_1 = require("./config.js");
const machineSession_1 = require("./machineSession.js");
const models_1 = require("./models.js");
const accountScope_1 = require("./accountScope.js");
const clientSignIns_1 = require("./clientSignIns.js");
const credentialStoreFailure_1 = require("./credentialStoreFailure.js");
function storeFailure(error, fallback, code = 'STORE_ERROR') {
    const diagnostic = (0, credentialStoreFailure_1.credentialStoreFailure)(error instanceof machineSession_1.CredentialStoreError || error instanceof models_1.ToolingError ? error.reason : undefined);
    return new models_1.ToolingError(code, diagnostic
        ? (code === 'PERSISTENCE_FAILED' ? fallback + ' ' : '') + diagnostic.message : fallback, { reason: diagnostic?.reason });
}
class AccountChangedError extends models_1.ToolingError {
    constructor() { super('AUTH_REJECTED', 'The MainSequence account or session changed. Refresh the current view before continuing.'); }
}
function requireBackend(input) {
    const backend = (0, config_1.normalizeBackendUrl)(input);
    let url;
    try {
        url = new URL(backend);
    }
    catch {
        throw new models_1.ToolingError('INVALID_REQUEST', 'An HTTP(S) backend URL is required.');
    }
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash || /[\r\n]/.test(backend)) {
        throw new models_1.ToolingError('INVALID_REQUEST', 'The backend must be an HTTP(S) URL without credentials, query, or fragment.');
    }
    // Keep the original normalized text: URL serialization would change the session account hash.
    return backend;
}
function expiry(access) {
    try {
        const exp = JSON.parse(Buffer.from(access.split('.')[1], 'base64url').toString()).exp;
        return typeof exp === 'number' && Number.isFinite(exp) ? new Date(exp * 1000).toISOString() : undefined;
    }
    catch {
        return undefined;
    }
}
/** " on 2026-09-30 18:45 UTC" when the token carries an expiry that has passed. */
function expiredOn(token) {
    const at = expiry(token);
    return at && Date.parse(at) <= Date.now() ? ` on ${at.slice(0, 16).replace('T', ' ')} UTC` : '';
}
/** A saved login lasts as long as its refresh token; the backend refuses it after that `exp`. */
function ended(session) {
    const at = session?.refresh ? expiry(session.refresh) : undefined;
    return !!at && Date.parse(at) <= Date.now();
}
/** Said instead of contacting the backend once the saved login has ended. */
function sessionEnded(backend, session, code = 'AUTH_REJECTED') {
    return new models_1.ToolingError(code, `The saved session for ${backend} ended${expiredOn(session.refresh)}. Sign in again.`);
}
/** Say which credentials the backend refused and how to repair them; no token value is included. */
function refusedCredentials(source, backend, token) {
    const when = expiredOn(token);
    if (source === 'environment') {
        return new models_1.ToolingError('AUTH_REJECTED', `The backend refused the credentials set in this process's environment (MAINSEQUENCE_ACCESS_TOKEN / MAINSEQUENCE_REFRESH_TOKEN) for ${backend}` +
            (when ? `: they expired${when}.` : '.') +
            ' They win over the saved session. Start the process without them to use the saved session, or sign in again and set a current pair.');
    }
    return new models_1.ToolingError('AUTH_REJECTED', `The backend refused the saved session for ${backend}` + (when ? `: it expired${when}.` : ': it was revoked or belongs to another backend.') +
        ' Sign in again.');
}
/** Said to a host with its own client id until it signs in once with the saved session. */
function clientSignInRequired(backend) {
    return new models_1.ToolingError('NOT_AUTHENTICATED', `This tool has not signed in to ${backend} yet. Sign in once from it; the MainSequence tools already signed in on this machine stay signed in.`);
}
function tokenPair(data, previous) {
    const access = data?.access || data?.access_token || data?.token || data?.jwt;
    const refresh = data?.refresh || data?.refresh_token || previous?.refresh;
    const user = data?.user || data?.profile || data?.metadata?.user || data?.user_metadata || {};
    const username = data?.username || data?.user_name || user?.username || user?.user_name || previous?.username || '';
    if (typeof access !== 'string' || !access || typeof refresh !== 'string' || !refresh) {
        throw new models_1.ToolingError('API_ERROR', 'The backend did not return a valid session pair.');
    }
    return { access, refresh, username: typeof username === 'string' ? username : '' };
}
class MachineSessionService {
    host;
    options;
    store;
    env;
    renewals = new Map();
    secrets = new Set();
    verifiedAccounts = new Map();
    /** [backend, username] pairs this process signed in with under its own client id. */
    signedInHere = new Set();
    constructor(host, options = {}) {
        this.host = host;
        this.options = options;
        this.env = { ...(options.env ?? process.env) };
        this.store = options.store === undefined ? (0, machineSession_1.openCredentialStore)({ env: this.env }) : options.store;
        for (const [key, value] of Object.entries(this.env)) {
            if (value && /TOKEN|CREDENTIAL_SECRET/i.test(key))
                this.secrets.add(value);
        }
    }
    /** Only for internal error/output sanitization; never a token transport. */
    sanitize(text) {
        let output = text;
        for (const secret of this.secrets) {
            if (output === secret)
                return '[redacted]';
            if (secret.length >= 8)
                output = output.split(secret).join('[redacted]');
        }
        return output
            .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g, '[redacted]')
            .replace(/(https?:\/\/)[^/\s@]+@/gi, '$1[redacted]@')
            .replace(/([?&](?:access_token|refresh_token|token|credential_secret|client_secret)=)[^&#\s]+/gi, '$1[redacted]');
    }
    remember(session) {
        if (session.access)
            this.secrets.add(session.access);
        if (session.refresh)
            this.secrets.add(session.refresh);
        return session;
    }
    client() {
        const id = this.options.clientId ?? clientSignIns_1.DEFAULT_CLIENT_ID;
        if (!(0, clientSignIns_1.validClientId)(id))
            throw new models_1.ToolingError('INVALID_REQUEST', 'The client id must be 3 to 64 lowercase letters, digits or hyphens, starting with a letter.');
        return id;
    }
    /** True for a host with its own client id that has not signed in with this backend's saved session and person. */
    async clientPending(backend, session) {
        const id = this.client();
        if (id === clientSignIns_1.DEFAULT_CLIENT_ID || this.signedInHere.has(JSON.stringify([backend, session.username])))
            return false;
        return !(await (0, clientSignIns_1.signedInClients)(this.options.clientSignInsPath ?? (0, clientSignIns_1.clientSignInsPath)(this.env), backend, session.username)).includes(id);
    }
    requireStore() {
        if (!this.store)
            throw new models_1.ToolingError('STORE_UNAVAILABLE', 'A machine credential store is required: macOS Keychain or Linux Secret Service with secret-tool.');
        return this.store;
    }
    async saved(backend) {
        try {
            const value = this.options.persistence ? await this.options.persistence.read(backend) : (0, machineSession_1.readSession)(this.requireStore(), backend);
            return value ? this.remember(value) : null;
        }
        catch (error) {
            if (error instanceof models_1.ToolingError)
                throw error;
            if (error instanceof machineSession_1.CredentialStoreError && error.reason === 'LOCKED')
                throw new models_1.ToolingError('KEYRING_LOCKED', error.message, { reason: 'LOCKED' });
            throw storeFailure(error, 'The machine session could not be read. Check that the credential store is available.');
        }
    }
    environment(backend) {
        if (this.env.MAINSEQUENCE_RUNTIME_CREDENTIAL_ID || this.env.MAINSEQUENCE_RUNTIME_CREDENTIAL_SECRET) {
            throw new models_1.ToolingError('UNSUPPORTED_ACTION', 'Runtime credentials are not a developer session. Use a separate developer process.');
        }
        if (this.env.MAINSEQUENCE_TOKEN)
            throw new models_1.ToolingError('INVALID_REQUEST', 'MAINSEQUENCE_TOKEN is unsupported; use explicit MAINSEQUENCE_ACCESS_TOKEN and MAINSEQUENCE_ENDPOINT.');
        if (!this.env.MAINSEQUENCE_ACCESS_TOKEN && !this.env.MAINSEQUENCE_REFRESH_TOKEN)
            return null;
        if (!this.env.MAINSEQUENCE_ENDPOINT || requireBackend(this.env.MAINSEQUENCE_ENDPOINT) !== backend) {
            throw new models_1.ToolingError('BACKEND_MISMATCH', 'Process credentials must name the same backend with MAINSEQUENCE_ENDPOINT.');
        }
        return this.remember({ access: this.env.MAINSEQUENCE_ACCESS_TOKEN || '', refresh: this.env.MAINSEQUENCE_REFRESH_TOKEN || '', username: '' });
    }
    async selected(backend) {
        const explicit = this.environment(backend);
        if (explicit)
            return { session: explicit, source: 'environment' };
        const session = await this.saved(backend);
        if (!session)
            throw new models_1.ToolingError('NOT_AUTHENTICATED', 'No session is saved for this backend. Run login.');
        if (await this.clientPending(backend, session))
            throw clientSignInRequired(backend);
        return { session, source: 'machine' };
    }
    async selectionIdentity(input) {
        const backend = requireBackend(input), { session, source } = await this.selected(backend);
        const expiresAt = expiry(session.access);
        return { key: crypto.createHash('sha256').update(JSON.stringify([backend, source, session.username, session.access, session.refresh])).digest('hex'),
            ...(expiresAt ? { expiresAt: Date.parse(expiresAt) } : {}) };
    }
    async http(backend, method, apiPath, body, access, timeoutMs) {
        this.options.signal?.throwIfAborted();
        if ((apiPath !== '/mcp' && !/^\/(api|auth)\//.test(apiPath)) || apiPath.includes('..'))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Only existing /api/, /auth/, or central /mcp endpoints can be requested.');
        const controller = new AbortController();
        const abort = () => controller.abort();
        this.options.signal?.addEventListener('abort', abort, { once: true });
        const budget = this.options.requestTimeoutMs ?? timeoutMs ?? 30_000;
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; controller.abort(); }, budget);
        try {
            const response = await (this.options.fetch ?? fetch)(backend + apiPath, {
                method, redirect: 'error', signal: controller.signal,
                // Opt-in shared transports may deduplicate only these stateless platform
                // reads. Never infer read safety from arbitrary project tool annotations.
                ...(apiPath === '/mcp' && body && typeof body === 'object' && (['initialize', 'notifications/initialized', 'tools/list'].includes(body.method)
                    || body.method === 'tools/call' && ['agent.list', 'agent.search', 'agent.get', 'resource_release.mcp_endpoints'].includes(body.params?.name)) ? { cache: 'force-cache' } : {}),
                headers: { 'Content-Type': 'application/json', ...(apiPath === '/mcp' ? { Accept: 'application/json, text/event-stream', 'MCP-Protocol-Version': '2025-11-25' } : {}), ...(access ? { Authorization: `Bearer ${access}` } : {}) },
                body: body === undefined ? undefined : JSON.stringify(body)
            });
            if (response.status === 401)
                throw new models_1.ToolingError('AUTH_REJECTED', 'The backend rejected the selected credentials.');
            // 401 is the backend's answer for an expired, revoked or unknown login; 403 is a permission
            // the account lacks, which no renewal or sign-in changes.
            if (response.status === 403) {
                const problem = await (0, mcpTransport_1.responseProblem)(response);
                throw new models_1.ToolingError('FORBIDDEN', problem.text ? (0, mcpTransport_1.failedResponse)(problem, `The backend ${backend}`, 'answered HTTP 403', `${method} ${apiPath}`)
                    : `The backend ${backend} denied ${method} ${apiPath} (HTTP 403): the signed-in account does not have permission for it.`);
            }
            // The backend's own title and detail say why ("Cloud tenancy required: …"); the status alone does not.
            if (!response.ok)
                throw new models_1.ToolingError('API_ERROR', (0, mcpTransport_1.failedResponse)(await (0, mcpTransport_1.responseProblem)(response), `The backend ${backend}`, `returned HTTP ${response.status}`, `${method} ${apiPath}`), { httpStatus: response.status });
            if (apiPath === '/mcp')
                return await (0, mcpTransport_1.readMcpResponse)(response, body, 'platform MCP ' + backend);
            if (response.status === 204)
                return undefined;
            const text = await response.text();
            // A write can succeed with nothing to return: adding a deploy key answers 200 with an empty body.
            // An empty read is still an error, since its caller needs the data.
            if (method !== 'GET' && !text.trim())
                return undefined;
            try {
                return JSON.parse(text);
            }
            catch {
                throw new models_1.ToolingError('API_ERROR', 'The backend returned an invalid JSON response.');
            }
        }
        catch (error) {
            if (this.options.signal?.aborted)
                throw new models_1.ToolingError('CANCELLED', 'The action was cancelled.');
            if (error instanceof models_1.ToolingError)
                throw error;
            throw new models_1.ToolingError('BACKEND_UNREACHABLE', `The backend ${backend} could not be reached for ${method} ${apiPath}: `
                + (timedOut ? `the request timed out after ${(0, mcpTransport_1.describeSeconds)(budget)} s` : (0, mcpTransport_1.failureReason)(error) || 'the connection failed') + '. The saved session has been kept.');
        }
        finally {
            clearTimeout(timer);
            this.options.signal?.removeEventListener('abort', abort);
        }
    }
    renew(backend, expectedAccount, stale) {
        const renewalKey = JSON.stringify([backend, expectedAccount]);
        const running = this.renewals.get(renewalKey);
        if (running)
            return running;
        const run = async () => {
            // Bypass cached state: another SDK process may have rotated the refresh token.
            const previous = await this.saved(backend);
            if (!previous?.refresh)
                throw new models_1.ToolingError('NOT_AUTHENTICATED', 'No refreshable machine session is saved for this backend.');
            if (expectedAccount !== undefined && previous.username && previous.username !== expectedAccount)
                throw this.accountChanged();
            if (ended(previous))
                throw sessionEnded(backend, previous);
            // Another host process may have renewed while this one waited for the
            // shared lease. Reuse its saved pair; never rotate it a second time.
            if (stale && previous.access && previous.access !== stale.access) {
                if (expectedAccount !== undefined)
                    await this.verifyAccount(backend, previous, expectedAccount);
                return previous;
            }
            let data;
            try {
                data = await this.http(backend, 'POST', '/auth/jwt-token/token/refresh/', { refresh: previous.refresh });
            }
            catch (error) {
                if (error instanceof models_1.ToolingError && error.code === 'AUTH_REJECTED')
                    throw refusedCredentials('machine', backend, previous.refresh);
                throw error;
            }
            const session = this.remember(tokenPair(data, previous));
            if (expectedAccount !== undefined) {
                const current = await this.saved(backend);
                // A shared transport can coalesce simultaneous rotations. Another client
                // may already have saved this exact returned pair; that is the same login.
                if (!current || (current.access !== previous.access || current.refresh !== previous.refresh)
                    && (current.access !== session.access || current.refresh !== session.refresh))
                    throw this.accountChanged();
            }
            // Refresh may rotate the old token. Keep the new pair even if the subsequent
            // profile check is unavailable; no domain request runs before that check passes.
            await this.persist(backend, session);
            if (expectedAccount !== undefined)
                await this.verifyAccount(backend, session, expectedAccount);
            return session;
        };
        const task = this.options.sessionLock ? this.options.sessionLock(backend, run, this.options.signal) : run();
        this.renewals.set(renewalKey, task);
        void task.finally(() => this.renewals.delete(renewalKey)).catch(() => { });
        return task;
    }
    async persist(backend, session) {
        try {
            if (this.options.persistence)
                await this.options.persistence.write(backend, session);
            else
                (0, machineSession_1.saveSession)(this.requireStore(), backend, session);
            const saved = await this.saved(backend);
            if (!saved || saved.access !== session.access || saved.refresh !== session.refresh)
                throw new Error('verification failed');
        }
        catch (error) {
            throw storeFailure(error, 'Authorization completed but the machine session could not be saved and verified.', 'PERSISTENCE_FAILED');
        }
    }
    async status(input, check = false) {
        const backend = requireBackend(input);
        const explicit = this.environment(backend);
        let session = explicit || ((this.store || this.options.persistence) ? await this.saved(backend) : null);
        const source = explicit ? 'environment' : session ? (this.options.persistence?.mode ?? 'machine') : 'none';
        let expiresAt = expiry(session?.access || '');
        // The end of the saved login is read from its refresh token, so an ended session is
        // reported signed out without contacting the backend. A process identity has no renewal.
        let sessionEndsAt = explicit ? undefined : expiry(session?.refresh || '');
        const usableAccess = Boolean(session?.access && (!expiresAt || Date.parse(expiresAt) > Date.now()));
        let authenticated = explicit ? usableAccess : Boolean((usableAccess || session?.refresh) && !ended(session));
        const clientPending = !explicit && authenticated && !!session && await this.clientPending(backend, session);
        if (clientPending)
            authenticated = false;
        if (check) {
            if (clientPending)
                throw clientSignInRequired(backend);
            if (!authenticated)
                throw !explicit && session && ended(session) ? sessionEnded(backend, session, 'NOT_AUTHENTICATED')
                    : new models_1.ToolingError('NOT_AUTHENTICATED', 'No usable session is selected for this backend.');
            const profile = await this.request(backend, 'GET', '/api/v1/users/me/');
            const username = profile?.user?.username || profile?.username;
            if (typeof username === 'string')
                session = { ...session, username };
            authenticated = true;
            const current = explicit || await this.saved(backend);
            expiresAt = expiry(current?.access || '');
            sessionEndsAt = explicit ? undefined : expiry(current?.refresh || '');
        }
        return {
            backend, authenticated, source,
            persistence: explicit ? 'environment' : this.options.persistence?.mode ?? (this.store ? 'machine' : 'unavailable'),
            store: this.options.persistence?.name ?? this.store?.name ?? null,
            ...(session?.username ? { username: session.username } : {}),
            ...(expiresAt ? { expiresAt } : {}), ...(sessionEndsAt ? { sessionEndsAt } : {}), ...(check ? { checked: true } : {}),
            ...(clientPending ? { clientSignInRequired: true } : {})
        };
    }
    async request(input, method, apiPath, body, retrySafe = method === 'GET', options) {
        return this.accountRequest(input, method, apiPath, body, retrySafe, options);
    }
    accountChanged() {
        return new AccountChangedError();
    }
    recordAccount(backend, session, profile, expectedAccount) {
        const username = profile?.user?.username || profile?.username;
        if (username !== expectedAccount) {
            this.verifiedAccounts.delete(JSON.stringify([backend, session.access]));
            throw this.accountChanged();
        }
        if (this.verifiedAccounts.size >= 32)
            this.verifiedAccounts.delete(this.verifiedAccounts.keys().next().value);
        this.verifiedAccounts.set(JSON.stringify([backend, session.access]), username);
    }
    async verifyAccount(backend, session, expectedAccount) {
        if (this.verifiedAccounts.get(JSON.stringify([backend, session.access])) === expectedAccount)
            return;
        this.recordAccount(backend, session, await this.http(backend, 'GET', '/api/v1/users/me/', undefined, session.access), expectedAccount);
    }
    /** The same selected credential is verified and used. A 401 retry must verify its new credential too. */
    async withAccount(input, expectedAccount) {
        const backend = requireBackend(input);
        (0, accountScope_1.validateExpectedAccount)(expectedAccount);
        const target = (value) => { if (requireBackend(value) !== backend)
            throw new models_1.ToolingError('BACKEND_MISMATCH', 'The request belongs to another backend.'); };
        const unsupported = async () => { throw new models_1.ToolingError('UNSUPPORTED_ACTION', 'Account-bound operations cannot change authentication.'); };
        const scoped = {
            request: (value, method, apiPath, body, retrySafe = method === 'GET', options) => {
                target(value);
                return this.accountRequest(backend, method, apiPath, body, retrySafe, options, expectedAccount);
            },
            status: async (value, check = true) => {
                target(value);
                // During one account-bound operation, reuse the identity verified for this
                // exact access token. Still reread shared credentials on every boundary;
                // a changed token must be verified before it can access the remote service.
                if (check)
                    await this.accountRequest(backend, 'GET', '/api/v1/users/me/', undefined, true, undefined, expectedAccount);
                const current = await this.selected(backend);
                await this.verifyAccount(backend, current.session, expectedAccount);
                const final = await this.selected(backend);
                if (final.source !== current.source || final.session.access !== current.session.access || final.session.refresh !== current.session.refresh)
                    throw this.accountChanged();
                const source = current.source === 'environment' ? 'environment' : this.options.persistence?.mode ?? 'machine';
                return { backend, authenticated: true, source, persistence: source,
                    store: source === 'environment' ? null : this.options.persistence?.name ?? this.store?.name ?? null,
                    username: expectedAccount, expiresAt: expiry(current.session.access),
                    ...(source !== 'environment' && expiry(current.session.refresh) ? { sessionEndsAt: expiry(current.session.refresh) } : {}), checked: true };
            },
            login: unsupported, logout: unsupported, refresh: unsupported,
            sanitize: text => this.sanitize(text),
        };
        await scoped.status(backend, true);
        return scoped;
    }
    async accountRequest(input, method, apiPath, body, retrySafe, options, expectedAccount) {
        if (options?.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0 || options.timeoutMs > 300000))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Request timeout must be between 1 and 300000 milliseconds.');
        const backend = requireBackend(input);
        let { session, source } = await this.selected(backend);
        if (source === 'machine' && ended(session))
            throw sessionEnded(backend, session);
        if (!session.access || (expiry(session.access) && Date.parse(expiry(session.access)) <= Date.now() + 30_000)) {
            if (source === 'machine')
                session = await this.renew(backend, expectedAccount, session);
            else if (!session.access)
                throw new models_1.ToolingError('NOT_AUTHENTICATED', 'The explicit environment has no access token.');
        }
        const send = async (selected) => {
            const checkSelected = async () => {
                if (expectedAccount === undefined)
                    return;
                const current = await this.selected(backend);
                if (current.source !== source || current.session.access !== selected.access || current.session.refresh !== selected.refresh)
                    throw this.accountChanged();
            };
            if (expectedAccount !== undefined && apiPath !== '/api/v1/users/me/')
                await this.verifyAccount(backend, selected, expectedAccount);
            await checkSelected();
            const value = await this.http(backend, method, apiPath, body, selected.access, options?.timeoutMs);
            if (expectedAccount !== undefined && apiPath === '/api/v1/users/me/')
                this.recordAccount(backend, selected, value, expectedAccount);
            await checkSelected();
            return value;
        };
        try {
            return await send(session);
        }
        catch (error) {
            if (!(error instanceof models_1.ToolingError) || error.code !== 'AUTH_REJECTED')
                throw error;
            // Scope failures are not expired-token failures and must never trigger a replay.
            if (error instanceof AccountChangedError)
                throw error;
            if (source === 'environment')
                throw refusedCredentials('environment', backend, session.access);
            if (!retrySafe)
                throw error;
            const latest = await this.saved(backend);
            const retry = latest?.access && latest.access !== session.access ? latest : await this.renew(backend, expectedAccount, session);
            try {
                return await send(retry);
            }
            catch (retryError) {
                if (retryError instanceof AccountChangedError)
                    throw retryError;
                if (retryError instanceof models_1.ToolingError && retryError.code === 'AUTH_REJECTED')
                    throw refusedCredentials('machine', backend, retry.refresh || retry.access);
                throw retryError;
            }
        }
    }
    async refresh(input) {
        const backend = requireBackend(input);
        const saved = await this.saved(backend);
        if (saved && await this.clientPending(backend, saved))
            throw clientSignInRequired(backend);
        await this.renew(backend); // Explicitly renew the saved machine pair, not a user process override.
        return this.machineStatus(backend);
    }
    async machineStatus(backend) {
        const session = await this.saved(backend);
        const sessionEndsAt = expiry(session?.refresh || '');
        return { backend, authenticated: Boolean((session?.access || session?.refresh) && !ended(session)), source: session ? (this.options.persistence?.mode ?? 'machine') : 'none', persistence: this.options.persistence?.mode ?? 'machine', store: this.options.persistence?.name ?? this.store?.name ?? null, username: session?.username, expiresAt: expiry(session?.access || ''), ...(sessionEndsAt ? { sessionEndsAt } : {}) };
    }
    async logout(input) {
        const backend = requireBackend(input);
        const session = await this.saved(backend);
        let revoked = false;
        try {
            if (session?.refresh) {
                await this.http(backend, 'POST', '/auth/cli/revoke/', { refresh: session.refresh });
                revoked = true;
            }
        }
        catch { /* local logout is still useful offline; report revocation separately */ }
        if (this.options.signal?.aborted)
            throw new models_1.ToolingError('CANCELLED', 'The action was cancelled.');
        try {
            if (this.options.persistence)
                await this.options.persistence.remove(backend);
            else
                (0, machineSession_1.clearSession)(this.requireStore(), backend);
        }
        catch (error) {
            throw storeFailure(error, 'The machine session could not be removed.');
        }
        return { revoked };
    }
    async login(input) {
        const backend = requireBackend(input);
        const clientId = this.client();
        if (!this.options.persistence)
            this.requireStore();
        // Probe before opening the browser. An old marked entry can be replaced by explicit login.
        try {
            await this.saved(backend);
        }
        catch (error) {
            if (!(error instanceof models_1.ToolingError && error.code === 'STORE_ERROR' && error.reason === 'FOREIGN_ENTRY'))
                throw error;
        }
        this.options.signal?.throwIfAborted();
        const state = crypto.randomBytes(32).toString('base64url');
        const verifier = crypto.randomBytes(64).toString('base64url');
        const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
        let resolveCallback;
        let rejectCallback;
        const callback = new Promise((resolve, reject) => { resolveCallback = resolve; rejectCallback = reject; });
        void callback.catch(() => { });
        let completed = false;
        const server = http.createServer((req, res) => {
            const parsed = new URL(req.url || '/', 'http://127.0.0.1');
            res.setHeader('Content-Type', 'text/plain; charset=utf-8');
            res.setHeader('Cache-Control', 'no-store');
            if (parsed.pathname !== '/callback') {
                res.writeHead(404).end('Not found');
                return;
            }
            if (parsed.searchParams.get('state') !== state) {
                res.writeHead(400).end('Invalid authorization state');
                return;
            }
            if (completed) {
                res.writeHead(409).end('Callback already handled');
                return;
            }
            completed = true;
            const code = parsed.searchParams.get('code');
            if (!code || parsed.searchParams.has('error')) {
                rejectCallback(new models_1.ToolingError('INVALID_CALLBACK', 'Browser authorization did not return an authorization code.'));
                res.writeHead(400).end('MainSequence authorization failed. Return to your developer tool.');
            }
            else {
                resolveCallback(code);
                res.end('MainSequence authorization received. Return to your developer tool to check that it was saved.');
            }
        });
        const abort = () => rejectCallback(new models_1.ToolingError('CANCELLED', 'Login was cancelled.'));
        this.options.signal?.addEventListener('abort', abort, { once: true });
        const timer = setTimeout(() => rejectCallback(new models_1.ToolingError('LOGIN_TIMEOUT', 'Timed out waiting for browser authorization.')), this.options.loginTimeoutMs ?? 300_000);
        try {
            await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
            const address = server.address();
            if (!address || typeof address === 'string')
                throw new models_1.ToolingError('BROWSER_FAILED', 'Could not start the loopback callback.');
            const redirectUri = `http://127.0.0.1:${address.port}/callback`;
            const params = new URLSearchParams({ client_id: clientId, response_type: 'code', state, redirect_uri: redirectUri, code_challenge: challenge, code_challenge_method: 'S256', prompt: 'select_account' });
            let opened = false;
            try {
                opened = await this.host.openBrowser(`${backend}/auth/cli/authorize/?${params}`);
            }
            catch { /* safe error below */ }
            if (!opened)
                throw new models_1.ToolingError('BROWSER_FAILED', 'Could not open the browser. Check your desktop browser configuration.');
            const code = await callback;
            const session = this.remember(tokenPair(await this.http(backend, 'POST', '/auth/cli/token/', { client_id: clientId, code, code_verifier: verifier, redirect_uri: redirectUri })));
            // The new sign-in becomes the shared session, saved under the session lease so that no renewal
            // of the session it replaces is saved over it. The replaced session is then signed out; running
            // tools reread the saved session and continue with the new one.
            const replace = async () => {
                let previous = null;
                try {
                    previous = await this.saved(backend);
                }
                catch { /* An unreadable entry is replaced unread. */ }
                await this.persist(backend, session);
                return previous;
            };
            const previous = this.options.sessionLock ? await this.options.sessionLock(backend, replace, this.options.signal) : await replace();
            if (previous?.refresh && previous.refresh !== session.refresh) {
                try {
                    await this.http(backend, 'POST', '/auth/cli/revoke/', { refresh: previous.refresh });
                }
                catch { /* Revocation is best-effort: the replaced session is no longer saved anywhere. */ }
            }
            let username = session.username;
            if (!username) {
                try {
                    // The fresh access token, directly: requests through the saved session wait for this sign-in.
                    const profile = await this.http(backend, 'GET', '/api/v1/users/me/', undefined, session.access);
                    const value = profile?.user?.username || profile?.username;
                    const latest = await this.saved(backend);
                    if (typeof value === 'string' && value.trim() && latest) {
                        username = value.trim();
                        await this.persist(backend, { ...latest, username });
                    }
                }
                catch { /* Profile is best-effort; the authorization pair is already durable. */ }
            }
            if (clientId !== clientSignIns_1.DEFAULT_CLIENT_ID) {
                this.signedInHere.add(JSON.stringify([backend, username]));
                try {
                    await (0, clientSignIns_1.recordClientSignIn)(this.options.clientSignInsPath ?? (0, clientSignIns_1.clientSignInsPath)(this.env), backend, username, clientId);
                }
                catch { /* This process remembers it; a later run asks for one more sign-in. */ }
            }
            this.options.signal?.throwIfAborted();
            return this.machineStatus(backend);
        }
        finally {
            clearTimeout(timer);
            this.options.signal?.removeEventListener('abort', abort);
            server.closeAllConnections();
            await new Promise(resolve => { if (server.listening)
                server.close(() => resolve());
            else
                resolve(); });
        }
    }
}
exports.MachineSessionService = MachineSessionService;
function createSessionService(host, options = {}) {
    return new MachineSessionService(host, options);
}
