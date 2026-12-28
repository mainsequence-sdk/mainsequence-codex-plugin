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
exports.HostAuthSession = void 0;
exports.authSecretKey = authSecretKey;
const crypto = __importStar(require("crypto"));
const fs = __importStar(require("fs"));
const config_1 = require("./config.js");
const machineSession_1 = require("./machineSession.js");
const SECRET_PREFIX = 'mainsequence.vscode.auth.v1';
const PROJECTIONS_KEY = 'mainsequence.auth.environmentProjections.v1';
const MACHINE_SESSION_AUTH_MODE = 'cli_browser';
// How long a session read from the machine's store is reused before the store is read again.
// Reading runs a program of the system, and the panel asks for the session many times in a row.
const MACHINE_SESSION_REUSE_MS = 5000;
/**
 * The signed-in session of each backend.
 *
 * With a credential store of the operating system (`machineStore`), the session is the machine
 * session the Main Sequence CLIs read and write: a login here serves them, and a login with a CLI
 * serves the extension. Repository `.env` files then name the backend and hold no token. Without
 * such a store the session stays in VS Code SecretStorage and its tokens are written to the
 * registered repositories' `.env`, as before.
 */
class HostAuthSession {
    secrets;
    state;
    now;
    policy;
    refreshes = new Map();
    machineReads = new Map();
    machineStore;
    constructor(secrets, state, machineStore = null, now = Date.now, policy = {}) {
        this.secrets = secrets;
        this.state = state;
        this.now = now;
        this.policy = policy;
        this.machineStore = machineStore;
    }
    /** Private host bridge. Never place these credentials in UI state, logs or action results. */
    persistence() {
        const owner = this;
        return {
            get name() { return owner.machineStore?.name ?? 'VS Code SecretStorage'; },
            get mode() { return owner.usesMachineSession() ? 'machine' : 'host'; },
            async read(backend) { const value = await owner.get(backend, true); return value.access || value.refresh ? value : null; },
            async write(backend, value) { await owner.save(value, backend); },
            async remove(backend) { await owner.clear(backend); }
        };
    }
    /** Whether the session lives in the machine's credential store, shared with the CLIs. */
    usesMachineSession() {
        return this.machineStore !== null;
    }
    async initialize() {
        const backend = (this.policy.backend?.() ?? process.env.MAINSEQUENCE_ENDPOINT ?? 'https://api.main-sequence.app');
        this.checkMachineStore(backend);
        this.policy.setTokenProjection?.(!this.machineStore);
        if (this.machineStore) {
            // Moves a session this extension saved before it used the machine's store.
            await this.get(backend);
            await this.removeProjectedTokens();
        }
        const legacy = normalizeTokens((this.policy.readLegacyTokens?.() ?? {}));
        if (!legacy.access || !legacy.refresh)
            return;
        const existing = await this.get(backend);
        if (!existing.access || !existing.refresh)
            await this.save(legacy, backend);
        if (!(this.policy.deleteLegacyTokens?.() ?? true))
            throw new Error('Could not remove the legacy plaintext token store.');
    }
    async get(backend = (this.policy.backend?.() ?? process.env.MAINSEQUENCE_ENDPOINT ?? 'https://api.main-sequence.app'), fresh = false) {
        if (!this.machineStore)
            return this.storedInSecrets(backend);
        const normalizedBackend = normalizeRequiredBackend(backend);
        const reused = this.machineReads.get(normalizedBackend);
        if (!fresh && reused && reused.until > this.now())
            return reused.tokens;
        return this.readMachineSession(normalizedBackend);
    }
    async save(tokens, backend = (this.policy.backend?.() ?? process.env.MAINSEQUENCE_ENDPOINT ?? 'https://api.main-sequence.app')) {
        const normalizedBackend = normalizeRequiredBackend(backend);
        const normalized = normalizeTokens(tokens);
        if (!normalized.access || !normalized.refresh) {
            throw new Error('Both access and refresh tokens are required.');
        }
        if (this.machineStore) {
            (0, machineSession_1.saveSession)(this.machineStore, normalizedBackend, normalized);
            await this.secrets.delete(authSecretKey(normalizedBackend));
            return this.remember(normalizedBackend, { ...normalized, authMode: MACHINE_SESSION_AUTH_MODE });
        }
        await this.secrets.store(authSecretKey(normalizedBackend), JSON.stringify(normalized));
        await this.synchronizeProjections(normalizedBackend, normalized);
        return normalized;
    }
    async refresh(exchange, backend = (this.policy.backend?.() ?? process.env.MAINSEQUENCE_ENDPOINT ?? 'https://api.main-sequence.app')) {
        const normalizedBackend = normalizeRequiredBackend(backend);
        const key = authSecretKey(normalizedBackend);
        const active = this.refreshes.get(key);
        if (active)
            return active;
        const operation = (async () => {
            // Read from the store itself: a CLI may have renewed or replaced the session meanwhile.
            const current = this.machineStore
                ? await this.readMachineSession(normalizedBackend)
                : await this.get(normalizedBackend);
            if (!current.refresh)
                throw new Error('Not logged in.');
            const refreshed = await exchange(current.refresh);
            const access = String(refreshed.access || '').trim();
            if (!access)
                throw new Error('Refresh succeeded but no access token was returned.');
            return this.save({
                ...current,
                access,
                refresh: String(refreshed.refresh || '').trim() || current.refresh
            }, normalizedBackend);
        })();
        this.refreshes.set(key, operation);
        try {
            return await operation;
        }
        finally {
            if (this.refreshes.get(key) === operation)
                this.refreshes.delete(key);
        }
    }
    async environment(backend = (this.policy.backend?.() ?? process.env.MAINSEQUENCE_ENDPOINT ?? 'https://api.main-sequence.app')) {
        const normalizedBackend = normalizeRequiredBackend(backend);
        const tokens = await this.get(normalizedBackend);
        if (!tokens.access || !tokens.refresh)
            throw new Error('Sign in before running this operation.');
        return {
            MAINSEQUENCE_ENDPOINT: normalizedBackend,
            MAINSEQUENCE_ACCESS_TOKEN: tokens.access,
            MAINSEQUENCE_REFRESH_TOKEN: tokens.refresh
        };
    }
    async registerProjection(repositoryPath, backend = (this.policy.backend?.() ?? process.env.MAINSEQUENCE_ENDPOINT ?? 'https://api.main-sequence.app')) {
        const normalizedBackend = normalizeRequiredBackend(backend);
        const projections = this.projections().filter(item => item.repositoryPath !== repositoryPath);
        projections.push({ repositoryPath, backend: normalizedBackend });
        await this.state.update(PROJECTIONS_KEY, projections);
    }
    async clear(backend = (this.policy.backend?.() ?? process.env.MAINSEQUENCE_ENDPOINT ?? 'https://api.main-sequence.app')) {
        const normalizedBackend = normalizeRequiredBackend(backend);
        await this.secrets.delete(authSecretKey(normalizedBackend));
        if (this.machineStore) {
            this.machineReads.delete(normalizedBackend);
            // Removes an entry it cannot read as well: deleting needs no consent.
            (0, machineSession_1.clearSession)(this.machineStore, normalizedBackend);
        }
        const retained = [];
        for (const projection of this.projections()) {
            if (projection.backend !== normalizedBackend) {
                retained.push(projection);
                continue;
            }
            try {
                // A repository keeps naming its backend when the session lives in the machine's store.
                if (this.machineStore)
                    this.policy.writeProjection?.(projection.repositoryPath, '', '', normalizedBackend);
                else
                    this.policy.removeProjection?.(projection.repositoryPath);
            }
            catch {
                retained.push(projection);
            }
        }
        await this.state.update(PROJECTIONS_KEY, retained);
        clearCanonicalProcessEnvironment(normalizedBackend);
        if (!(this.policy.deleteLegacyTokens?.() ?? true))
            throw new Error('Could not remove the legacy plaintext token store.');
    }
    /** A machine store that cannot be reached at all is not used: the extension works as before. */
    checkMachineStore(backend) {
        if (!this.machineStore)
            return;
        try {
            (0, machineSession_1.readSession)(this.machineStore, backend);
        }
        catch (error) {
            // An entry another program wrote is replaced by the next login; the store itself works.
            if (!(error instanceof machineSession_1.ForeignEntryError))
                this.machineStore = null;
        }
    }
    async storedInSecrets(backend) {
        const raw = await this.secrets.get(authSecretKey(backend));
        if (!raw)
            return emptyTokens();
        try {
            return normalizeTokens(JSON.parse(raw));
        }
        catch {
            return emptyTokens();
        }
    }
    remember(backend, tokens) {
        this.machineReads.set(backend, { tokens, until: this.now() + MACHINE_SESSION_REUSE_MS });
        return tokens;
    }
    async readMachineSession(backend) {
        const store = this.machineStore;
        try {
            const session = (0, machineSession_1.readSession)(store, backend);
            if (session)
                return this.remember(backend, { ...session, authMode: MACHINE_SESSION_AUTH_MODE });
        }
        catch {
            // Unreadable is not signed in: a login replaces the entry.
        }
        // A session this extension saved before it used the machine's store moves there once.
        const earlier = await this.storedInSecrets(backend);
        if (earlier.access && earlier.refresh) {
            try {
                (0, machineSession_1.saveSession)(store, backend, earlier);
                await this.secrets.delete(authSecretKey(backend));
                return this.remember(backend, { ...earlier, authMode: MACHINE_SESSION_AUTH_MODE });
            }
            catch {
                return earlier;
            }
        }
        return this.remember(backend, emptyTokens());
    }
    /** Once: repositories this extension wrote tokens into keep the backend and lose the tokens. */
    async removeProjectedTokens() {
        const retained = [];
        for (const projection of this.projections()) {
            // A repository that was deleted has nothing left to clean.
            if (!fs.existsSync(projection.repositoryPath))
                continue;
            try {
                this.policy.writeProjection?.(projection.repositoryPath, '', '', projection.backend);
            }
            catch {
                retained.push(projection);
            }
        }
        await this.state.update(PROJECTIONS_KEY, retained);
    }
    projections() {
        const value = this.state.get(PROJECTIONS_KEY, []);
        if (!Array.isArray(value))
            return [];
        return value.filter(item => Boolean(item?.repositoryPath && item?.backend));
    }
    async synchronizeProjections(backend, tokens) {
        for (const projection of this.projections()) {
            if (projection.backend !== backend)
                continue;
            try {
                this.policy.writeProjection?.(projection.repositoryPath, tokens.access, tokens.refresh, backend);
            }
            catch {
                // A missing or read-only checkout must not invalidate the authenticated session.
            }
        }
    }
}
exports.HostAuthSession = HostAuthSession;
function authSecretKey(backend) {
    const normalized = normalizeRequiredBackend(backend);
    const digest = crypto.createHash('sha256').update(normalized, 'utf8').digest('hex').slice(0, 16);
    return `${SECRET_PREFIX}.${digest}`;
}
function normalizeRequiredBackend(backend) {
    const normalized = (0, config_1.normalizeBackendUrl)(backend);
    if (!normalized)
        throw new Error('MainSequence backend URL is required.');
    return normalized;
}
function normalizeTokens(value) {
    return {
        username: String(value?.username || ''),
        access: String(value?.access || ''),
        refresh: String(value?.refresh || ''),
        authMode: String(value?.authMode || value?.auth_mode || 'cli_browser')
    };
}
function emptyTokens() {
    return { username: '', access: '', refresh: '', authMode: 'cli_browser' };
}
function clearCanonicalProcessEnvironment(backend) {
    if ((0, config_1.normalizeBackendUrl)(process.env.MAINSEQUENCE_ENDPOINT) === backend) {
        delete process.env.MAINSEQUENCE_ENDPOINT;
        delete process.env.MAINSEQUENCE_ACCESS_TOKEN;
        delete process.env.MAINSEQUENCE_REFRESH_TOKEN;
    }
}
