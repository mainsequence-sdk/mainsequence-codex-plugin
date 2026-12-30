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
exports.isProgram = isProgram;
exports.createSharedTransport = createSharedTransport;
exports.runSharedTransportWorker = runSharedTransportWorker;
/** Opt-in, per-user HTTP owner for desktop hosts with one process per chat.
 * Credentials and cached responses stay in memory. The Unix socket, or the named pipe on Windows,
 * is local IPC, not a new login, backend, public listener, or autonomous poller. Both ends prove
 * they hold the token in the user's private directory before any request crosses it: on Windows
 * the pipe's name is visible to every user and could be taken first.
 */
const net = __importStar(require("node:net"));
const http = __importStar(require("node:http"));
const https = __importStar(require("node:https"));
const fs = __importStar(require("node:fs"));
const path = __importStar(require("node:path"));
const os = __importStar(require("node:os"));
const node_crypto_1 = require("node:crypto");
const node_child_process_1 = require("node:child_process");
const node_stream_1 = require("node:stream");
const mcpTransport_1 = require("./mcpTransport.js");
const PROTOCOL = 3, MAX_BYTES = 8_000_000, MAX_FRAME = 12_000_000;
const unavailable = () => new Error('Shared MainSequence transport disconnected. No request was replayed. Read the saved operation receipt before recovery.');
const hash = (input) => (0, node_crypto_1.createHash)('sha256').update(input).digest('hex');
function headerPairs(headers) { const pairs = []; headers.forEach((value, key) => pairs.push([key, value])); return pairs; }
const windows = process.platform === 'win32';
function privateDirectory(directory) {
    fs.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const stat = fs.lstatSync(directory);
    // On Windows the user's temporary folder is private by its access list; mode bits and uid say nothing.
    if (!stat.isDirectory() || stat.isSymbolicLink() || !windows && (stat.uid !== process.getuid?.() || (stat.mode & 0o077)))
        throw new Error('Shared transport requires a private directory owned by the current user.');
}
/** Where the worker listens: a socket in the private directory, or on Windows a pipe named after it. */
const endpoint = (directory) => windows ? `\\\\.\\pipe\\mainsequence-http-v${PROTOCOL}-${hash(path.resolve(directory)).slice(0, 24)}` : path.join(directory, 'transport.sock');
const tokenFile = (directory) => path.join(directory, 'token');
const proof = (token, side, nonce) => (0, node_crypto_1.createHmac)('sha256', token).update(side + ':' + nonce).digest('hex');
function sameProof(expected, given) {
    return typeof given === 'string' && given.length === expected.length && (0, node_crypto_1.timingSafeEqual)(Buffer.from(given), Buffer.from(expected));
}
/** What a worker started from here needs of the environment; Windows networking needs its system folders. */
function workerEnvironment() {
    const keep = windows ? ['PATH', 'SystemRoot', 'SYSTEMROOT', 'windir', 'TEMP', 'TMP', 'USERPROFILE', 'APPDATA', 'LOCALAPPDATA', 'ComSpec', 'PATHEXT'] : ['PATH'];
    return { ...Object.fromEntries(keep.filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]])), HOME: os.homedir() };
}
function frames(socket, receive) {
    let buffer = '';
    socket.setEncoding('utf8');
    socket.on('data', chunk => {
        buffer += chunk;
        if (buffer.length > MAX_FRAME) {
            socket.destroy();
            return;
        }
        let end;
        while ((end = buffer.indexOf('\n')) >= 0) {
            const line = buffer.slice(0, end);
            buffer = buffer.slice(end + 1);
            try {
                receive(JSON.parse(line));
            }
            catch {
                socket.destroy();
                return;
            }
        }
    });
}
/** True inside a MainSequence program (Node.js and a plugin's code in one executable), where
 * process.execPath is that program, not Node.js. Defined here because the worker's own sources are
 * captured below and must not need another module. */
function isProgram() {
    try {
        return require('node:sea').isSea();
    }
    catch {
        return false;
    }
}
/** All participating processes share one owner. No fallback creates a private pool. */
function createSharedTransport(options = {}) {
    const user = windows ? hash(os.userInfo().username).slice(0, 12) : String(process.getuid());
    const directory = options.directory ?? path.join(os.tmpdir(), `ms-http-v${PROTOCOL}-${user}-${hash(os.homedir()).slice(0, 12)}`);
    const socketPath = endpoint(directory);
    // Capture the worker and its two internal dependencies now. Codex can remove
    // this installation while a chat is alive; a later reconnect still works.
    // A program holds the worker's code already and starts the worker as itself.
    const program = isProgram();
    const modules = program ? {} : Object.fromEntries(['sharedTransport', 'mcpTransport', 'models'].map(name => [name, fs.readFileSync(path.join(__dirname, name + '.js'), 'utf8')]));
    const workerSource = `const sources=${JSON.stringify(modules)},cache={};function load(name){if(cache[name])return cache[name].exports;const m={exports:{}};cache[name]=m;const r=id=>id.startsWith('./')?load(id.slice(2).replace(/\\.js$/,'')):require(id);r.main=name==='sharedTransport'?m:null;new Function('require','module','exports','__filename','__dirname',sources[name])(r,m,m.exports,'sharedTransport.js','.');return m.exports;}process.argv=['node','worker','--shared-http-worker',${JSON.stringify(directory)}];load('sharedTransport');`;
    let socket, connecting, closed = false;
    const pending = new Map();
    async function connect() {
        if (closed)
            throw unavailable();
        if (socket && !socket.destroyed)
            return socket;
        if (connecting)
            return connecting;
        connecting = (async () => {
            privateDirectory(directory);
            // Connected only once the worker proved it holds the token; nothing is sent to anyone else.
            const attempt = () => new Promise((resolve, reject) => {
                const next = net.createConnection(socketPath), nonce = (0, node_crypto_1.randomBytes)(16).toString('hex');
                const fail = (error) => { next.destroy(); reject(error); };
                const timer = setTimeout(() => fail(new Error('The shared transport did not answer.')), 2000);
                next.once('error', fail);
                next.once('connect', () => { next.write(JSON.stringify({ op: 'hello', nonce }) + '\n'); });
                let buffer = '';
                const hello = (chunk) => {
                    buffer += chunk.toString('utf8');
                    const end = buffer.indexOf('\n');
                    if (end < 0) {
                        if (buffer.length > 4096)
                            fail(new Error('The shared transport answered wrongly.'));
                        return;
                    }
                    next.removeListener('data', hello);
                    clearTimeout(timer);
                    let answer, token;
                    try {
                        answer = JSON.parse(buffer.slice(0, end));
                        token = fs.readFileSync(tokenFile(directory), 'utf8');
                    }
                    catch {
                        fail(new Error('The shared transport answered wrongly.'));
                        return;
                    }
                    if (!sameProof(proof(token, 'worker', nonce), answer?.proof) || typeof answer.nonce !== 'string') {
                        fail(new Error('The shared transport did not prove it is this user\'s.'));
                        return;
                    }
                    next.write(JSON.stringify({ op: 'auth', proof: proof(token, 'client', answer.nonce) }) + '\n');
                    next.removeListener('error', fail);
                    if (buffer.length > end + 1)
                        next.unshift(Buffer.from(buffer.slice(end + 1), 'utf8'));
                    resolve(next);
                };
                next.on('data', hello);
            });
            let next;
            try {
                next = await attempt();
            }
            catch {
                // The worker takes an exclusive lock before listening; concurrent clients
                // may start contenders but only one can own the upstream connection pool.
                const env = workerEnvironment();
                const worker = program
                    ? (0, node_child_process_1.spawn)(process.execPath, ['--shared-http-worker', directory], { cwd: os.homedir(), detached: true, stdio: 'ignore', env, windowsHide: true })
                    : (0, node_child_process_1.spawn)(process.execPath, ['-'], { cwd: os.homedir(), detached: true, stdio: ['pipe', 'ignore', 'ignore'], env, windowsHide: true });
                if (!program) {
                    worker.stdin.on('error', () => { });
                    worker.stdin.end(workerSource);
                }
                worker.on('error', () => { });
                worker.unref();
                // A worker starts in well under a second; many processes starting at once on a slow machine take longer.
                for (const deadline = Date.now() + 10_000; !next && Date.now() < deadline;) {
                    await new Promise(resolve => setTimeout(resolve, 30));
                    try {
                        next = await attempt();
                    }
                    catch { /* startup, not an HTTP replay */ }
                }
            }
            if (!next)
                throw unavailable();
            if (closed) {
                next.destroy();
                throw unavailable();
            }
            socket = next;
            next.on('error', () => { });
            next.on('close', () => { if (socket === next)
                socket = undefined; for (const task of pending.values())
                task.reject(unavailable()); pending.clear(); });
            frames(next, message => {
                const task = pending.get(message.id);
                if (!task)
                    return;
                pending.delete(message.id);
                if (!pending.size)
                    next.unref();
                if (message.error)
                    task.reject(new Error(message.error));
                else
                    task.resolve(message.result);
            });
            next.unref();
            return next;
        })().finally(() => { connecting = undefined; });
        return connecting;
    }
    async function rpc(op, request, signal) {
        signal?.throwIfAborted();
        const connection = await connect();
        signal?.throwIfAborted();
        const id = (0, node_crypto_1.randomUUID)();
        return new Promise((resolve, reject) => {
            const abort = () => { pending.delete(id); connection.write(JSON.stringify({ op: 'cancel', id }) + '\n'); if (!pending.size)
                connection.unref(); reject(signal?.reason ?? unavailable()); };
            pending.set(id, { resolve: value => { signal?.removeEventListener('abort', abort); resolve(value); }, reject: error => { signal?.removeEventListener('abort', abort); reject(error); } });
            signal?.addEventListener('abort', abort, { once: true });
            connection.ref();
            connection.write(JSON.stringify({ id, op, request }) + '\n');
        });
    }
    const transport = async (input, init = {}) => {
        if (input instanceof Request || (init.body !== undefined && init.body !== null && typeof init.body !== 'string'))
            throw new Error('Shared transport accepts URL requests with optional text bodies.');
        const request = { url: String(input), method: init.method ?? 'GET', headers: headerPairs(new Headers(init.headers)),
            ...(typeof init.body === 'string' ? { body: init.body } : {}), read: init.cache === 'force-cache', fresh: init.cache === 'reload' };
        const value = await rpc('fetch', request, init.signal);
        return new Response([204, 205, 304].includes(value.status) ? null : Buffer.from(value.body, 'base64'), { status: value.status, headers: value.headers });
    };
    const sessionLock = async (backend, run, signal) => {
        const key = hash(backend), lease = await rpc('acquire', { key }, signal);
        try {
            signal?.throwIfAborted();
            return await run();
        }
        finally {
            await rpc('release', { key, lease }).catch(() => { });
        }
    };
    return { fetch: transport, sessionLock, status: () => rpc('status'), invalidate: () => rpc('invalidate'), close() { closed = true; socket?.destroy(); } };
}
function cacheTtl(request) {
    const url = new URL(request.url);
    if (request.method === 'POST')
        return request.read ? 30_000 : 0;
    if (request.method !== 'GET')
        return 0;
    if (url.pathname === '/api/v1/users/me/')
        return 5_000;
    if (/^\/api\/v1\/command-center\/agents\/[a-f0-9-]+\/icon\/$/.test(url.pathname))
        return 300_000;
    if (/^\/api\/v1\/(organization-environments|command-center\/agents|code-repositories|code-repository-branches|organization-projects)\//.test(url.pathname))
        return 30_000;
    return 0;
}
function readKey(request) {
    // IDs are transport correlation only; share reads and restore each caller's ID.
    let body = request.body;
    if (request.read && body) {
        const value = JSON.parse(body);
        delete value.id;
        body = JSON.stringify(value);
    }
    return hash(JSON.stringify([request.url, request.method, [...request.headers].sort(), body]));
}
function responseFor(value, request) {
    if (!request.read || !request.body || value.status !== 200)
        return value;
    const body = JSON.parse(request.body);
    if (!Object.hasOwn(body, 'id'))
        return value;
    const response = JSON.parse(Buffer.from(value.body, 'base64').toString());
    return { ...value, body: Buffer.from(JSON.stringify({ ...response, id: body.id })).toString('base64') };
}
/** A worker listens moments after it writes its lock; until then a live owner may not answer yet. */
const STARTING_MS = 5_000;
/** Whether anything listens where the worker would. A listener slow to accept is still there. */
function answering(socketPath) {
    return new Promise(resolve => {
        const probe = net.createConnection(socketPath);
        const finish = (value) => { clearTimeout(timer); probe.destroy(); resolve(value); };
        const timer = setTimeout(() => finish(true), 2000);
        probe.once('connect', () => finish(true));
        probe.once('error', () => finish(false));
    });
}
/** The lock as found: when it was written and what it says. */
function readLock(lock) {
    try {
        return { written: fs.statSync(lock).mtimeMs, text: fs.readFileSync(lock, 'utf8') };
    }
    catch {
        return undefined;
    }
}
/** Whether the lock still names a live worker. Its pid alone does not say: a worker killed with its
 * host (closing a chat can end the whole process tree) leaves its lock, and Windows soon gives that pid
 * to another process. Trusting the pid, every later worker took such a lock for live and quit, and
 * every request failed until the folder was removed. A lock whose pid runs is live while it is new (its worker is
 * starting) or while a worker answers; so is an unreadable one (its writer may still be writing). */
async function ownerAlive(found, socketPath) {
    try {
        process.kill(JSON.parse(found.text).pid, 0);
    }
    catch (error) {
        if (error.code === 'ESRCH')
            return false;
    }
    return Date.now() - found.written < STARTING_MS || answering(socketPath);
}
async function runWorker(directory) {
    privateDirectory(directory);
    const lock = path.join(directory, 'owner.json'), socketPath = endpoint(directory);
    try {
        fs.writeFileSync(lock, JSON.stringify({ pid: process.pid }), { flag: 'wx', mode: 0o600 });
    }
    catch (error) {
        if (error.code !== 'EEXIST')
            return;
        const found = readLock(lock);
        if (found && await ownerAlive(found, socketPath))
            return;
        // Serialize stale recovery too, and keep it short: remove only the lock found stale above,
        // never another contender's new one.
        const recovery = path.join(directory, 'recover.lock');
        let fd;
        try {
            fd = fs.openSync(recovery, 'wx', 0o600);
        }
        catch {
            return;
        }
        try {
            const now = readLock(lock);
            if (now && (now.written !== found?.written || now.text !== found?.text))
                return;
            if (now)
                try {
                    fs.unlinkSync(lock);
                }
                catch (e) {
                    if (e.code !== 'ENOENT')
                        throw e;
                }
        }
        finally {
            fs.closeSync(fd);
            fs.unlinkSync(recovery);
        }
        return runWorker(directory);
    }
    const httpAgent = new http.Agent({ keepAlive: true, maxSockets: 2, maxTotalSockets: 8, maxFreeSockets: 2 });
    const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 2, maxTotalSockets: 8, maxFreeSockets: 2 });
    const sockets = new Set(), cache = new Map();
    const jobs = new Map();
    let epoch = 0, requests = 0, cacheHits = 0, coalesced = 0, bytes = 0;
    const instanceId = (0, node_crypto_1.randomUUID)(), invalidate = () => { epoch++; cache.clear(); bytes = 0; };
    const leases = new Map();
    function grant(key) { const first = leases.get(key)?.[0]; if (first)
        send(first.socket, first.id, first.token);
    else
        leases.delete(key); }
    function releaseFor(socket, id) {
        for (const [key, queue] of leases) {
            const first = queue[0];
            const keep = queue.filter(lease => lease.socket !== socket || id && lease.id !== id);
            leases.set(key, keep);
            if (keep[0] !== first)
                grant(key);
        }
    }
    const upstream = async (request, signal) => {
        requests++;
        const url = new URL(request.url);
        const response = await new Promise((resolve, reject) => {
            const call = (url.protocol === 'https:' ? https : http).request(url, { method: request.method, headers: Object.fromEntries(request.headers),
                agent: url.protocol === 'https:' ? httpsAgent : httpAgent, signal, timeout: 300_000 }, result => {
                const headers = new Headers();
                for (const [key, value] of Object.entries(result.headers))
                    if (value !== undefined)
                        headers.set(key, Array.isArray(value) ? value.join(', ') : value);
                resolve(new Response([204, 205, 304].includes(result.statusCode) ? null : node_stream_1.Readable.toWeb(result), { status: result.statusCode, headers }));
                if ([204, 205, 304].includes(result.statusCode))
                    result.resume();
            });
            call.on('timeout', () => call.destroy(new Error('HTTP timeout')));
            call.on('error', reject);
            call.end(request.body);
        });
        const headers = headerPairs(response.headers);
        if (request.method === 'POST' && /json|event-stream/.test(response.headers.get('content-type') ?? '') && request.body && response.ok) {
            let message;
            try {
                message = JSON.parse(request.body);
            }
            catch { /* regular POST */ }
            if (message?.jsonrpc === '2.0') {
                const body = await (0, mcpTransport_1.readMcpResponse)(response, message);
                return { status: response.status, headers: headers.filter(([key]) => !['content-type', 'content-length', 'content-encoding'].includes(key)).concat([['content-type', 'application/json']]), body: body === undefined ? '' : Buffer.from(JSON.stringify(body)).toString('base64') };
            }
        }
        const reader = response.body?.getReader();
        let size = 0;
        const parts = [];
        if (reader)
            try {
                while (true) {
                    const next = await reader.read();
                    if (next.done)
                        break;
                    size += next.value.length;
                    if (size > MAX_BYTES)
                        throw new Error('Response size exceeded');
                    parts.push(Buffer.from(next.value));
                }
            }
            finally {
                await reader.cancel().catch(() => { });
            }
        return { status: response.status, headers, body: Buffer.concat(parts).toString('base64') };
    };
    function send(socket, id, result, error) { if (!socket.destroyed)
        socket.write(JSON.stringify({ id, ...(error ? { error } : { result }) }) + '\n'); }
    // A new token for each worker, written before it listens: a client that reaches this worker reads it.
    const token = (0, node_crypto_1.randomBytes)(32).toString('hex');
    fs.writeFileSync(tokenFile(directory) + '.' + process.pid, token, { mode: 0o600 });
    fs.renameSync(tokenFile(directory) + '.' + process.pid, tokenFile(directory));
    const server = net.createServer(socket => {
        sockets.add(socket);
        const identity = (0, node_crypto_1.randomUUID)();
        socket.on('error', () => { });
        const challenge = (0, node_crypto_1.randomBytes)(16).toString('hex');
        let stage = 'hello';
        const handshake = setTimeout(() => { if (stage !== 'ready')
            socket.destroy(); }, 5000);
        handshake.unref();
        const detach = (id) => { for (const job of jobs.values()) {
            for (const [key, listener] of job.listeners)
                if (listener.socket === socket && (!id || listener.id === id))
                    job.listeners.delete(key);
            if (!job.listeners.size)
                job.controller.abort();
        } };
        socket.on('close', () => { sockets.delete(socket); detach(); releaseFor(socket); });
        frames(socket, message => {
            if (stage === 'hello') {
                if (message?.op !== 'hello' || typeof message.nonce !== 'string' || message.nonce.length > 64) {
                    socket.destroy();
                    return;
                }
                stage = 'auth';
                socket.write(JSON.stringify({ proof: proof(token, 'worker', message.nonce), nonce: challenge }) + '\n');
                return;
            }
            if (stage === 'auth') {
                if (message?.op !== 'auth' || !sameProof(proof(token, 'client', challenge), message.proof)) {
                    socket.destroy();
                    return;
                }
                stage = 'ready';
                clearTimeout(handshake);
                return;
            }
            const id = message.id;
            if (typeof id !== 'string' || id.length > 100) {
                socket.destroy();
                return;
            }
            if (message.op === 'cancel') {
                detach(id);
                releaseFor(socket, id);
                return;
            }
            if (message.op === 'acquire' || message.op === 'release') {
                const key = message.request?.key;
                if (typeof key !== 'string' || !/^[a-f0-9]{64}$/.test(key)) {
                    socket.destroy();
                    return;
                }
                const queue = leases.get(key) || [];
                if (message.op === 'acquire') {
                    if (queue.length >= 256) {
                        send(socket, id, undefined, 'Too many pending session operations.');
                        return;
                    }
                    queue.push({ socket, id, token: (0, node_crypto_1.randomUUID)() });
                    leases.set(key, queue);
                    if (queue.length === 1)
                        grant(key);
                }
                else {
                    if (queue[0]?.socket === socket && queue[0].token === message.request.lease) {
                        queue.shift();
                        grant(key);
                    }
                    send(socket, id);
                }
                return;
            }
            if (message.op === 'invalidate') {
                invalidate();
                send(socket, id);
                return;
            }
            if (message.op === 'status') {
                const count = (agent) => [...Object.values(agent.sockets), ...Object.values(agent.freeSockets)].reduce((sum, values) => sum + (values?.length || 0), 0);
                send(socket, id, { protocol: PROTOCOL, instanceId, pid: process.pid, clients: sockets.size, requests, cacheHits, coalesced, active: jobs.size, connections: count(httpAgent) + count(httpsAgent), maxConnectionsPerOrigin: 2 });
                return;
            }
            if (message.op !== 'fetch' || jobs.size >= 256) {
                send(socket, id, undefined, 'Shared transport is busy or the operation is unsupported.');
                return;
            }
            const request = message.request;
            let url;
            try {
                url = new URL(request.url);
            }
            catch {
                socket.destroy();
                return;
            }
            if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !['GET', 'POST'].includes(request.method) || !Array.isArray(request.headers) || (request.body && Buffer.byteLength(request.body) > 1_000_000)) {
                socket.destroy();
                return;
            }
            const renewal = request.method === 'POST' && url.pathname === '/auth/jwt-token/token/refresh/';
            const read = request.method === 'GET' || request.read || renewal, key = read ? readKey(request) : (0, node_crypto_1.randomUUID)();
            if (!read || request.fresh)
                invalidate();
            const flightKey = epoch + ':' + key;
            const found = cache.get(key);
            if (found && found.until > Date.now()) {
                cacheHits++;
                send(socket, id, responseFor(found.value, request));
                return;
            }
            if (found) {
                bytes -= found.value.body.length;
                cache.delete(key);
            }
            let job = jobs.get(flightKey);
            if (job?.controller.signal.aborted)
                job = undefined;
            if (job)
                coalesced++;
            else {
                const controller = new AbortController(), startedEpoch = epoch;
                job = { controller, listeners: new Map(), promise: upstream(request, controller.signal) };
                jobs.set(flightKey, job);
                const owned = job;
                void owned.promise.then(value => {
                    if (!read || value.status === 401 || value.status === 403)
                        invalidate();
                    let ttl = cacheTtl(request);
                    const auth = request.headers.find(([name]) => name === 'authorization')?.[1];
                    try {
                        const exp = JSON.parse(Buffer.from(auth.split('.')[1], 'base64url').toString()).exp;
                        if (typeof exp === 'number')
                            ttl = Math.min(ttl, exp * 1000 - Date.now() - 5000);
                    }
                    catch { /* opaque token: bounded TTL */ }
                    let success = value.status >= 200 && value.status < 300;
                    if (request.read && value.body) {
                        try {
                            const result = JSON.parse(Buffer.from(value.body, 'base64').toString());
                            success = success && !result.error && !result.result?.isError;
                        }
                        catch {
                            success = false;
                        }
                    }
                    if (success && ttl > 0 && epoch === startedEpoch && !controller.signal.aborted) {
                        while (cache.size >= 256 || bytes + value.body.length > 24_000_000) {
                            const oldest = cache.keys().next().value;
                            if (!oldest)
                                break;
                            bytes -= cache.get(oldest).value.body.length;
                            cache.delete(oldest);
                        }
                        cache.set(key, { value, until: Date.now() + ttl, epoch });
                        bytes += value.body.length;
                    }
                    for (const listener of owned.listeners.values())
                        send(listener.socket, listener.id, responseFor(value, listener.request));
                }, () => { if (!read)
                    invalidate(); for (const listener of owned.listeners.values())
                    send(listener.socket, listener.id, undefined, 'MainSequence HTTP request failed. It was not replayed.'); }).finally(() => { if (jobs.get(flightKey) === owned)
                    jobs.delete(flightKey); });
            }
            job.listeners.set(identity + id, { socket, id, request });
        });
    });
    const cleanup = () => {
        for (const job of jobs.values())
            job.controller.abort();
        httpAgent.destroy();
        httpsAgent.destroy();
        server.close();
        // A pipe goes with its server; a socket file and the lock are removed.
        for (const file of [...(windows ? [] : [socketPath]), lock])
            try {
                fs.unlinkSync(file);
            }
            catch { /* already cleaned */ }
    };
    for (const signal of ['SIGINT', 'SIGTERM'])
        process.once(signal, () => { cleanup(); process.exit(0); });
    if (!windows)
        try {
            fs.unlinkSync(socketPath);
        }
        catch { /* first launch */ }
    server.on('error', () => { cleanup(); process.exitCode = 1; });
    server.listen(socketPath, () => { if (!windows)
        fs.chmodSync(socketPath, 0o600); });
    let idleSince = Date.now();
    setInterval(() => { if (sockets.size || jobs.size)
        idleSince = Date.now();
    else if (Date.now() - idleSince > 30_000) {
        cleanup();
        process.exit(0);
    } }, 1000).unref();
}
/** Runs the per-user HTTP worker in this process: how a program plays it (see program.ts). */
function runSharedTransportWorker(directory) { void runWorker(directory).catch(() => { process.exitCode = 1; }); }
if (require.main === module && process.argv[2] === '--shared-http-worker')
    runSharedTransportWorker(process.argv[3]);
