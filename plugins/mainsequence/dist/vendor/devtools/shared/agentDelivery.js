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
exports.AgentDelivery = void 0;
const node_fs_1 = require("node:fs");
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const os = __importStar(require("node:os"));
const node_crypto_1 = require("node:crypto");
const models_1 = require("./models.js");
const session_1 = require("./session.js");
const hash = (value) => (0, node_crypto_1.createHash)('sha256').update(JSON.stringify(value)).digest('hex');
const uuid = (value) => {
    if (typeof value !== 'string' || !/^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value))
        throw new models_1.ToolingError('INVALID_REQUEST', 'A valid saved request or agent identifier is required.');
    return value.toLowerCase();
};
const failStore = () => new models_1.ToolingError('STORE_ERROR', 'Saved agent requests could not be read safely. Existing requests were kept; no message was resent.');
const live = (pid) => { try {
    process.kill(pid, 0);
    return true;
}
catch (e) {
    return e.code !== 'ESRCH';
} };
const view = (r) => { const { owner: _, ...publicRequest } = r; return structuredClone(publicRequest); };
/** A live owner writes its record within moments of creating the lock; an empty lock this old was left by a killed process. */
const EMPTY_LOCK_STALE_MS = 10_000;
const finished = (r) => !['pending', 'preparing', 'sending'].includes(r.state);
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const defaultDirectory = () => path.join(process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support', 'MainSequenceCLI')
    : process.platform === 'win32' ? path.join(process.env.APPDATA || os.homedir(), 'MainSequenceCLI') : path.join(os.homedir(), '.config', 'mainsequence'), 'agent-delivery-v1');
/**
 * Durable, account/chat-scoped delivery. A receipt can be read repeatedly; a send is never replayed.
 * Native turn cancellation only cancels the caller's wait. Accepted work has its own bounded lifetime.
 * Process loss during a send is uncertain, not evidence of failure or permission to send again.
 */
class AgentDelivery {
    options;
    directory;
    jobs = new Map();
    constructor(options) {
        this.options = options;
        this.directory = path.resolve(options.directory || defaultDirectory());
    }
    scope(input) {
        if (!input || typeof input.host !== 'string' || !/^[a-z][a-z0-9-]{0,63}$/.test(input.host)
            || typeof input.conversationId !== 'string' || !input.conversationId.trim() || input.conversationId.length > 512
            || typeof input.account !== 'string' || !input.account.trim() || input.account.length > 300)
            throw new models_1.ToolingError('INVALID_REQUEST', 'A verified account and host conversation are required.');
        const scope = { ...input, backend: (0, session_1.requireBackend)(input.backend) };
        return { scope, key: hash([scope.host, scope.conversationId, scope.backend, scope.account]) };
    }
    async verify(scope, signal) {
        signal?.throwIfAborted();
        const result = await this.options.createDispatch(signal)({ action: 'auth-status', backend: scope.backend, check: true });
        const data = result.data;
        if (result.status !== 'success')
            throw new models_1.ToolingError(result.error?.code || 'AUTH_REJECTED', result.summary);
        if (!data?.authenticated || data.username !== scope.account)
            throw new models_1.ToolingError('AUTH_REJECTED', 'The MainSequence account changed. Refresh before accessing saved agent requests.');
        signal?.throwIfAborted();
    }
    async secureDirectory() {
        await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
        const stat = await fs.lstat(this.directory);
        if (!stat.isDirectory() || stat.isSymbolicLink() || (process.getuid && stat.uid !== process.getuid()))
            throw failStore();
        await fs.chmod(this.directory, 0o700);
    }
    async readFile(file, lockRead = false) {
        const handle = await fs.open(file, node_fs_1.constants.O_RDONLY | (node_fs_1.constants.O_NOFOLLOW || 0));
        try {
            const stat = await handle.stat();
            if (lockRead && stat.nlink === 0)
                throw Object.assign(new Error('The lock was released while opening it.'), { code: 'ENOENT' });
            // A lock is linked into place from its owner's private file, so it briefly has two names.
            if (!stat.isFile() || stat.nlink !== 1 && !(lockRead && stat.nlink === 2) || stat.size > 36_000_000 || (process.getuid && stat.uid !== process.getuid()))
                throw failStore();
            return await handle.readFile('utf8');
        }
        finally {
            await handle.close();
        }
    }
    async locked(key, run) {
        await this.secureDirectory();
        const file = path.join(this.directory, key + '.json'), lock = file + '.lock';
        const owner = { pid: process.pid, token: (0, node_crypto_1.randomUUID)() };
        let acquired = false;
        const deadline = Date.now() + 3000;
        while (!acquired) {
            // The lock appears with its owner already in it: the record is written to a private file, which is
            // then linked into place, failing while another lock exists. A process killed at any moment leaves
            // no lock, or one naming a dead owner that the next caller reclaims; never an empty one.
            const pending = `${lock}.${owner.token}.tmp`;
            try {
                const handle = await fs.open(pending, 'wx', 0o600);
                try {
                    await handle.writeFile(JSON.stringify(owner));
                    await handle.sync();
                }
                finally {
                    await handle.close();
                }
                await fs.link(pending, lock);
                acquired = true;
            }
            catch (error) {
                if (error.code !== 'EEXIST')
                    throw failStore();
                let previous;
                try {
                    previous = JSON.parse(await this.readFile(lock, true));
                }
                catch (e) {
                    // An empty lock is an older version's, made before its owner record was written: still being
                    // written while it is new, left by a killed process once it is stale.
                    if (e instanceof SyntaxError && await this.reclaimEmptyLock(lock))
                        continue;
                    if (Date.now() >= deadline)
                        throw failStore();
                    if (e instanceof SyntaxError || e.code === 'ENOENT') {
                        await sleep(25);
                        continue;
                    }
                    throw failStore();
                }
                if (!Number.isSafeInteger(previous.pid) || previous.pid <= 0 || typeof previous.token !== 'string')
                    throw failStore();
                if (!live(previous.pid)) {
                    // One durable reclamation claim per dead owner prevents deleting a replacement lock.
                    const claim = lock + '.reclaim-' + uuid(previous.token);
                    try {
                        const handle = await fs.open(claim, 'wx', 0o600);
                        await handle.close();
                    }
                    catch {
                        throw new models_1.ToolingError('PROJECT_BUSY', 'Agent storage recovery is already running. Try reading status again.');
                    }
                    // An owner killed between linking its lock and removing its private file left that second name.
                    await fs.unlink(`${lock}.${uuid(previous.token)}.tmp`).catch(() => { });
                    if (await this.readFile(lock) !== JSON.stringify(previous))
                        throw failStore();
                    await fs.unlink(lock);
                    continue;
                }
                if (Date.now() >= deadline)
                    throw new models_1.ToolingError('PROJECT_BUSY', 'Another agent request is updating local storage. Try reading status again.');
                await sleep(25);
            }
            finally {
                await fs.unlink(pending).catch(() => { });
            }
        }
        try {
            let state;
            try {
                state = JSON.parse(await this.readFile(file));
            }
            catch (e) {
                if (e.code !== 'ENOENT')
                    throw failStore();
                state = { version: 1, scope: key, requests: {} };
            }
            if (state?.version !== 1 || state.scope !== key || !state.requests || Array.isArray(state.requests) || typeof state.requests !== 'object' || Object.keys(state.requests).length > 256)
                throw failStore();
            for (const [id, r] of Object.entries(state.requests)) {
                if (!r || uuid(id) !== id || r.requestId !== id || r.messageId !== id || typeof r.message !== 'string' || r.message.length > 64000
                    || typeof r.agentName !== 'string' || !['pending', 'preparing', 'sending', 'delivered', 'failed', 'uncertain', 'cancelled', 'expired'].includes(r.state)
                    || !/^host_[a-f0-9]{64}$/.test(r.handleId) || !Number.isFinite(Date.parse(r.createdAt))
                    || !r.submission || !Number.isSafeInteger(r.submission.attempts) || r.submission.attempts < 0
                    || !['not-submitted', 'attempted', 'acknowledged', 'unknown'].includes(r.submission.outcome)
                    || !Number.isSafeInteger(r.sendAttempts) || r.sendAttempts < 0 || r.sendAttempts > 1 || !Number.isFinite(Date.parse(r.expiresAt)))
                    throw failStore();
                // 'failed' is reserved for a completed devtools result proving no remote mutation.
                // Early development records counted entry into agent-send before its preflight.
                if (r.state === 'failed')
                    r.sendAttempts = 0;
                uuid(r.agentUid);
                uuid(r.environmentUid);
                if (r.sessionUid)
                    uuid(r.sessionUid);
                if (r.conversationKey)
                    uuid(r.conversationKey);
                if (r.continuationTaskUid)
                    uuid(r.continuationTaskUid);
                if (r.taskRequestId)
                    uuid(r.taskRequestId);
                if (r.state === 'delivered' && (!r.receipt || typeof r.receipt.message !== 'string' || !r.receipt.message || r.receipt.sessionUid !== r.sessionUid))
                    throw failStore();
                if (['preparing', 'sending'].includes(r.state)) {
                    if (!r.owner || !Number.isSafeInteger(r.owner.pid) || r.owner.pid <= 0 || typeof r.owner.token !== 'string')
                        throw failStore();
                    if (!live(r.owner.pid)) {
                        r.state = r.state === 'sending' ? 'uncertain' : 'pending';
                        r.reason = r.state === 'uncertain' ? 'The process ended during dispatch. Delivery is unknown; resend is blocked.' : 'Preparation was interrupted before sending. Recover this same request.';
                        delete r.owner;
                    }
                }
                if ((r.state === 'pending' || (r.state === 'failed' && r.sendAttempts === 0)) && Date.parse(r.expiresAt) <= Date.now()) {
                    r.state = 'expired';
                    r.reason = 'This request expired without being sent.';
                }
            }
            const save = async () => {
                const serialized = JSON.stringify(state);
                if (Buffer.byteLength(serialized) > 36_000_000)
                    throw failStore();
                const temporary = file + '.' + (0, node_crypto_1.randomUUID)() + '.tmp', handle = await fs.open(temporary, 'wx', 0o600);
                try {
                    await handle.writeFile(serialized);
                    await handle.sync();
                }
                finally {
                    await handle.close();
                }
                try {
                    await fs.rename(temporary, file);
                    const directory = await fs.open(this.directory, 'r');
                    try {
                        await directory.sync();
                    }
                    finally {
                        await directory.close();
                    }
                }
                finally {
                    await fs.unlink(temporary).catch(() => { });
                }
            };
            const result = await run(state, save);
            await save();
            return result;
        }
        finally {
            await fs.unlink(lock);
        }
    }
    /** Removes an empty lock older than any write of its owner record could take, once, under a durable claim. */
    async reclaimEmptyLock(lock) {
        const stat = await fs.lstat(lock).catch(() => null);
        if (!stat || !stat.isFile() || stat.size !== 0 || Date.now() - stat.mtimeMs < EMPTY_LOCK_STALE_MS)
            return false;
        const claim = `${lock}.reclaim-empty-${stat.ino}-${Math.floor(stat.mtimeMs)}`;
        try {
            const handle = await fs.open(claim, 'wx', 0o600);
            await handle.close();
        }
        catch {
            throw new models_1.ToolingError('PROJECT_BUSY', 'Agent storage recovery is already running. Try reading status again.');
        }
        const current = await fs.lstat(lock).catch(() => null);
        if (!current || current.ino !== stat.ino || current.size !== 0 || current.mtimeMs !== stat.mtimeMs)
            return true;
        await fs.unlink(lock);
        return true;
    }
    /** Prepare a stable conversation without sending an introductory message. */
    async prepare(input, selection, signal) {
        const { scope, key } = this.scope(input), environmentUid = uuid(selection.environmentUid), agentUid = uuid(selection.agentUid);
        const conversationKey = selection.conversationKey === undefined ? undefined : uuid(selection.conversationKey);
        await this.verify(scope, signal);
        const dispatch = this.options.createDispatch(signal), target = { backend: scope.backend, expectedAccount: scope.account, environmentUid, agentUid };
        const handleId = 'host_' + hash(conversationKey ? [key, environmentUid, agentUid, conversationKey] : [key, environmentUid, agentUid]);
        const session = await dispatch({ action: 'agent-session', ...target, handleId });
        if (session.status !== 'success')
            throw new models_1.ToolingError(session.error?.code || 'API_ERROR', session.summary);
        const sessionUid = uuid(session.data?.sessionUid);
        const ready = await dispatch({ action: 'agent-readiness', ...target, sessionUid, timeoutMs: 90000 });
        if (ready.status !== 'success')
            throw new models_1.ToolingError(ready.error?.code || 'API_ERROR', ready.summary);
        return { sessionUid, handleId, ready: true };
    }
    async stage(input, draft, signal) {
        const { scope, key } = this.scope(input), requestId = uuid(draft.requestId), agentUid = uuid(draft.agentUid), environmentUid = uuid(draft.environmentUid);
        if (typeof draft.message !== 'string' || !draft.message.trim() || draft.message.length > 64000)
            throw new models_1.ToolingError('INVALID_REQUEST', 'Enter a message of 1–64000 characters.');
        const conversationKey = draft.conversationKey === undefined ? undefined : uuid(draft.conversationKey);
        const responseKind = draft.responseKind ?? 'message';
        if (!['message', 'task'].includes(responseKind))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Choose message or task response mode.');
        await this.verify(scope, signal);
        const detail = await this.options.createDispatch(signal)({ action: 'agent-get', backend: scope.backend, expectedAccount: scope.account, environmentUid, agentUid });
        const agent = detail.data?.agent;
        if (detail.status !== 'success')
            throw new models_1.ToolingError(detail.error?.code || 'API_ERROR', detail.summary);
        if (!agent || agent.uid !== agentUid || !agent.responseKinds.includes(responseKind))
            throw new models_1.ToolingError('UNSUPPORTED_ACTION', 'This agent does not support the selected response mode.');
        const previousTask = draft.taskRequestId ? await this.get(scope, uuid(draft.taskRequestId), signal) : undefined;
        if (previousTask && (responseKind !== 'task' || previousTask.agentUid !== agentUid || previousTask.environmentUid !== environmentUid || !previousTask.task))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Continue only a saved task belonging to this agent and environment.');
        signal?.throwIfAborted();
        return this.locked(key, async (state) => {
            const same = (r) => r.agentUid === agentUid && r.environmentUid === environmentUid && r.message === draft.message && (r.responseKind ?? 'message') === responseKind && r.conversationKey === conversationKey && r.taskRequestId === draft.taskRequestId;
            const previous = state.requests[requestId];
            if (previous) {
                if (!same(previous))
                    throw new models_1.ToolingError('INVALID_REQUEST', 'This request ID already belongs to different immutable content.');
                return view(previous);
            }
            const duplicate = Object.values(state.requests).find(r => same(r) && ['pending', 'preparing', 'sending', 'uncertain'].includes(r.state));
            if (duplicate)
                return view(duplicate);
            if (Object.keys(state.requests).length >= 256)
                throw new models_1.ToolingError('STORE_ERROR', 'This conversation reached its saved request limit. Existing receipts are retained.');
            const request = { requestId, messageId: requestId, agentUid, environmentUid, agentName: agent.name.slice(0, 300), message: draft.message, responseKind, ...(previousTask ? { taskRequestId: previousTask.requestId, continuationTaskUid: uuid(previousTask.task.taskUid) } : {}), ...(conversationKey ? { conversationKey } : {}),
                handleId: previousTask?.handleId ?? 'host_' + hash(conversationKey ? [key, environmentUid, agentUid, conversationKey] : [key, environmentUid, agentUid]), createdAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 86400000).toISOString(),
                state: 'pending', sendAttempts: 0, submission: { attempts: 0, outcome: 'not-submitted' } };
            state.requests[requestId] = request;
            return view(request);
        });
    }
    async list(input, signal) {
        const { scope, key } = this.scope(input);
        await this.verify(scope, signal);
        return this.locked(key, async (state) => Object.values(state.requests).map(view));
    }
    async get(input, id, signal) {
        const requestId = uuid(id);
        const requests = await this.list(input, signal), request = requests.find(r => r.requestId === requestId);
        if (!request)
            throw new models_1.ToolingError('INVALID_REQUEST', 'No saved request with this ID belongs to this account and conversation.');
        return request;
    }
    async submission(input, id, outcome, signal) {
        if (!['attempted', 'acknowledged', 'unknown'].includes(outcome))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Invalid submission outcome.');
        const { scope, key } = this.scope(input), requestId = uuid(id);
        await this.verify(scope, signal);
        return this.locked(key, async (state) => {
            const r = state.requests[requestId];
            if (!r)
                throw new models_1.ToolingError('INVALID_REQUEST', 'Unknown saved request.');
            r.submission.outcome = outcome;
            if (outcome === 'attempted')
                r.submission.attempts++;
            return view(r);
        });
    }
    async cancel(input, id, signal) {
        const { scope, key } = this.scope(input), requestId = uuid(id);
        await this.verify(scope, signal);
        return this.locked(key, async (state) => {
            const r = state.requests[requestId];
            if (!r)
                throw new models_1.ToolingError('INVALID_REQUEST', 'Unknown saved request.');
            if (r.state !== 'pending' && r.state !== 'cancelled')
                throw new models_1.ToolingError('INVALID_REQUEST', 'An accepted or completed message cannot be unsent. Read its saved status.');
            r.state = 'cancelled';
            r.reason = 'Cancelled before dispatch.';
            return view(r);
        });
    }
    async deliver(input, id, signal) {
        const { scope, key } = this.scope(input), requestId = uuid(id);
        await this.verify(scope, signal);
        const owner = { pid: process.pid, token: (0, node_crypto_1.randomUUID)() };
        const claimed = await this.locked(key, async (state) => {
            signal?.throwIfAborted();
            const r = state.requests[requestId];
            if (!r)
                throw new models_1.ToolingError('INVALID_REQUEST', 'Unknown saved request in this conversation.');
            // Explicit recovery may repeat preparation when the durable marker proves no send began.
            // Ambiguous transport failures remain uncertain and are never eligible.
            if (r.state !== 'pending' && !(r.state === 'failed' && r.sendAttempts === 0))
                return false;
            // The guard covers one conversation: its handle already names the chat, environment, agent and
            // conversation key, and a task continuation keeps the handle of the task it continues.
            const unresolved = Object.values(state.requests).filter(other => other.requestId !== requestId && ['preparing', 'sending', 'uncertain'].includes(other.state));
            const blocking = unresolved.filter(other => other.handleId === r.handleId);
            if (blocking.some(other => other.state === 'uncertain')) {
                throw new models_1.ToolingError('PROJECT_BUSY', 'An earlier message in this agent conversation has an uncertain delivery, so nothing more can be sent in it. Do not resend that message. A different message can be sent in a new conversation with this agent.');
            }
            if (blocking.length) {
                throw new models_1.ToolingError('PROJECT_BUSY', 'This agent conversation has a running delivery. Wait for its existing request to finish before sending another.');
            }
            // A new conversation must not become a way to resend a message that may already have arrived.
            if (unresolved.some(other => other.agentUid === r.agentUid && other.environmentUid === r.environmentUid && other.message.trim() === r.message.trim())) {
                throw new models_1.ToolingError('PROJECT_BUSY', 'This same message to this agent has a running or uncertain delivery in another conversation. Read the status of that request; do not resend it.');
            }
            r.state = 'preparing';
            r.owner = owner;
            delete r.reason;
            return true;
        });
        if (claimed) {
            const jobKey = key + requestId;
            const job = this.run(scope, key, requestId, owner).catch(() => { });
            this.jobs.set(jobKey, job);
            void job.finally(() => { if (this.jobs.get(jobKey) === job)
                this.jobs.delete(jobKey); });
        }
        return this.wait(scope, requestId, signal);
    }
    async wait(input, id, signal, waitMs = 25000) {
        if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 30000)
            throw new models_1.ToolingError('INVALID_REQUEST', 'Wait must be between zero and 30 seconds.');
        const { scope, key } = this.scope(input), requestId = uuid(id);
        await this.verify(scope, signal);
        const deadline = Date.now() + waitMs;
        while (true) {
            signal?.throwIfAborted();
            const r = await this.locked(key, async (state) => { const value = state.requests[requestId]; if (!value)
                throw new models_1.ToolingError('INVALID_REQUEST', 'Unknown saved request.'); return view(value); });
            if (finished(r) || r.state === 'pending' || Date.now() >= deadline) {
                await this.verify(scope, signal);
                return r;
            }
            await sleep(Math.min(250, Math.max(1, deadline - Date.now())));
        }
    }
    /** Reads/cancels only a task obtained from this chat's durable receipt; never sends a message. */
    async task(input, id, action, signal) {
        if (!['get', 'wait', 'cancel'].includes(action))
            throw new models_1.ToolingError('INVALID_REQUEST', 'Choose get, wait or cancel.');
        const { scope, key } = this.scope(input), r = await this.get(input, id, signal);
        if (!r.task || !r.sessionUid)
            throw new models_1.ToolingError('INVALID_REQUEST', 'This request has no accepted agent task.');
        const taskUid = uuid(r.task.taskUid);
        const result = await this.options.createDispatch(signal)({ action: action === 'cancel' ? 'agent-task-cancel' : action === 'wait' ? 'agent-task-wait' : 'agent-task-get',
            backend: scope.backend, expectedAccount: scope.account, environmentUid: r.environmentUid, agentUid: r.agentUid, taskUid });
        if (result.status !== 'success')
            throw new models_1.ToolingError(result.error?.code || 'API_ERROR', result.summary);
        const task = result.data;
        if (task.taskUid !== taskUid || task.sessionUid !== r.sessionUid)
            throw new models_1.ToolingError('API_ERROR', 'The task response does not match this saved request.');
        return this.locked(key, async (state) => {
            const record = state.requests[r.requestId];
            // Older responses from concurrent reads must not overwrite newer task progress.
            if (Number(task.eventCursor ?? 0) >= Number(record.task?.eventCursor ?? 0)) {
                record.task = task;
                record.receipt = { completedAt: new Date().toISOString(), sessionUid: r.sessionUid, message: JSON.stringify(task) };
            }
            return view(record);
        });
    }
    async run(scope, key, id, owner) {
        const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 12 * 60_000);
        const dispatch = this.options.createDispatch(controller.signal);
        const update = async (fn) => this.locked(key, async (state) => {
            const r = state.requests[id];
            if (r?.owner?.token !== owner.token)
                throw failStore();
            fn(r);
            return view(r);
        });
        let sending = false;
        try {
            const r = await update(() => { }), selection = { backend: scope.backend, environmentUid: r.environmentUid, agentUid: r.agentUid, expectedAccount: scope.account };
            const prepared = await dispatch({ action: 'agent-session', ...selection, handleId: r.handleId });
            if (prepared.status !== 'success')
                throw new models_1.ToolingError(prepared.error?.code || 'API_ERROR', prepared.summary);
            const sessionUid = uuid(prepared.data?.sessionUid);
            await update(record => { record.sessionUid = sessionUid; });
            const ready = await dispatch({ action: 'agent-readiness', ...selection, sessionUid, timeoutMs: this.options.readinessTimeoutMs ?? 300000 });
            if (ready.status !== 'success')
                throw new models_1.ToolingError(ready.error?.code || 'API_ERROR', ready.summary);
            controller.signal.throwIfAborted();
            await update(record => { record.state = 'sending'; record.sendAttempts = 1; });
            sending = true;
            const result = await dispatch({ action: 'agent-send', ...selection, ...(r.continuationTaskUid ? { taskUid: r.continuationTaskUid } : { sessionUid }), message: r.message, messageId: r.messageId, responseKind: r.responseKind ?? 'message' });
            const reply = result.data;
            await update(record => {
                if (result.status === 'success' && reply?.responseKind === 'task' && r.responseKind === 'task' && reply.sessionUid === sessionUid && reply.taskUid) {
                    uuid(reply.taskUid);
                    record.state = 'delivered';
                    record.task = reply;
                    record.receipt = { completedAt: new Date().toISOString(), sessionUid, message: JSON.stringify(reply) };
                }
                else if (result.status === 'success' && reply?.responseKind === 'message' && typeof reply.message === 'string' && reply.message.trim() && reply.sessionUid === sessionUid) {
                    record.state = 'delivered';
                    record.receipt = { completedAt: new Date().toISOString(), sessionUid, message: reply.message };
                }
                else {
                    record.state = result.effects || result.status === 'success' ? 'uncertain' : 'failed';
                    if (record.state === 'failed')
                        record.sendAttempts = 0; // AgentClient proved its preflight failed before a2a.send_message.
                    record.reason = record.state === 'uncertain' ? 'The agent may have received this message. Resend is blocked.' : result.summary.slice(0, 2000);
                }
                delete record.owner;
            });
        }
        catch (error) {
            await update(record => {
                record.state = sending ? 'uncertain' : 'failed';
                record.reason = sending ? 'Dispatch did not produce a durable reply. Resend is blocked.' : error instanceof models_1.ToolingError ? error.message.slice(0, 2000) : 'Preparation failed before sending. No agent message was sent.';
                delete record.owner;
            }).catch(() => { });
        }
        finally {
            clearTimeout(timer);
        }
    }
}
exports.AgentDelivery = AgentDelivery;
