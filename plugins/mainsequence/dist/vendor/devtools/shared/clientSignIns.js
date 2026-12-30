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
exports.DEFAULT_CLIENT_ID = void 0;
exports.validClientId = validClientId;
exports.clientSignInsPath = clientSignInsPath;
exports.signedInClients = signedInClients;
exports.recordClientSignIn = recordClientSignIn;
/**
 * Which tools have signed in with the shared machine session, per backend and person.
 *
 * Every tool shares one machine session per backend (`machineSession.ts`). A tool with its own
 * client id signs in once under that id, so the platform records that the person connected it.
 * After that it uses the shared session like every other tool. This file remembers those sign-ins.
 * It holds no secret: backend URLs, a username and client ids.
 */
const node_crypto_1 = require("node:crypto");
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const stateDirectory_1 = require("./stateDirectory.js");
/** The client id of the terminal command lines, and of any host that names none. */
exports.DEFAULT_CLIENT_ID = 'mainsequence-cli';
const CLIENT_ID = /^[a-z][a-z0-9-]{2,63}$/;
const FILE_VERSION = 1;
const MAX_BACKENDS = 64;
const MAX_CLIENTS = 16;
function validClientId(value) {
    return typeof value === 'string' && CLIENT_ID.test(value);
}
function clientSignInsPath(env = process.env) {
    return path.join((0, stateDirectory_1.mainSequenceStateDirectory)(env), 'client-sign-ins.json');
}
async function readEntries(file) {
    let raw;
    try {
        raw = await fs.readFile(file, 'utf8');
    }
    catch {
        return {};
    }
    try {
        const value = JSON.parse(raw);
        const backends = value && typeof value === 'object' && value.backends && typeof value.backends === 'object' && !Array.isArray(value.backends) ? value.backends : {};
        const entries = {};
        for (const [backend, entry] of Object.entries(backends)) {
            if (!entry || typeof entry.username !== 'string' || !Array.isArray(entry.clients))
                continue;
            entries[backend] = { username: entry.username, clients: entry.clients.filter(validClientId).slice(0, MAX_CLIENTS) };
        }
        return entries;
    }
    catch {
        return {};
    }
}
/** The client ids that signed in with the saved session of `backend` while `username` was signed in. */
async function signedInClients(file, backend, username) {
    const entry = (await readEntries(file))[backend];
    return entry && entry.username === username ? entry.clients : [];
}
/**
 * Remember that `clientId` signed in to `backend` as `username`. A sign-in by another person starts
 * the list again. Two tools that record at the same moment can lose one entry; that tool then asks
 * for one more sign-in, which is the only cost.
 */
async function recordClientSignIn(file, backend, username, clientId) {
    const entries = await readEntries(file);
    const previous = entries[backend];
    const clients = previous && previous.username === username ? previous.clients.filter(id => id !== clientId) : [];
    delete entries[backend];
    // Newest backend last, so the oldest is dropped first when the file is full.
    entries[backend] = { username, clients: [...clients, clientId].slice(-MAX_CLIENTS) };
    const kept = Object.fromEntries(Object.entries(entries).slice(-MAX_BACKENDS));
    await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
    const temporary = `${file}.${(0, node_crypto_1.randomUUID)()}.tmp`;
    try {
        await fs.writeFile(temporary, JSON.stringify({ v: FILE_VERSION, backends: kept }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
    }
    finally {
        await fs.rm(temporary, { force: true });
    }
}
