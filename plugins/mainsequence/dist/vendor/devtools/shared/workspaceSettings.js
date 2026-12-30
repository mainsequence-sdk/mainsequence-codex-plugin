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
exports.readDesktopPreferences = readDesktopPreferences;
exports.writeWorkspacePreferences = writeWorkspacePreferences;
const fs = __importStar(require("node:fs/promises"));
const path = __importStar(require("node:path"));
const os = __importStar(require("node:os"));
const node_crypto_1 = require("node:crypto");
const models_1 = require("./models.js");
const session_1 = require("./session.js");
const repositories_1 = require("./repositories.js");
function location(options) {
    const home = options.homeDir ?? os.homedir(), env = options.env ?? process.env;
    return options.configPath ?? path.join(process.platform === 'darwin' ? path.join(home, 'Library', 'Application Support', 'MainSequenceCLI') : process.platform === 'win32' ? path.join(env.APPDATA || home, 'MainSequenceCLI') : path.join(home, '.config', 'mainsequence'), 'config.json');
}
async function read(file) {
    try {
        const stat = await fs.lstat(file);
        if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1000000)
            throw Error();
        const value = JSON.parse(await fs.readFile(file, 'utf8'));
        if (!value || Array.isArray(value) || typeof value !== 'object')
            throw Error();
        return value;
    }
    catch (e) {
        if (e.code === 'ENOENT')
            return {};
        throw new models_1.ToolingError('STORE_ERROR', 'Workspace settings could not be read safely. Existing settings were preserved.');
    }
}
async function readDesktopPreferences(options = {}) {
    const config = await read(location(options));
    return { ...await (0, repositories_1.readWorkspacePreferences)(options), commandCenterUrl: typeof config.command_center_url === 'string' ? config.command_center_url : '' };
}
/** Updates only the non-secret workspace fields given, preserving every other CLI setting: a host that
 * shares only the repositories folder (Claude Desktop) saves `{ baseDir }` alone. */
async function writeWorkspacePreferences(input, options = {}) {
    if (input.backend === undefined && input.baseDir === undefined && input.commandCenterUrl === undefined)
        throw new models_1.ToolingError('INVALID_REQUEST', 'Name a workspace setting to save.');
    const updates = {};
    if (input.backend !== undefined)
        updates.backend_url = (0, session_1.requireBackend)(input.backend);
    if (input.baseDir !== undefined)
        updates.mainsequence_path = (0, repositories_1.repositoriesFolder)(input.baseDir, options.homeDir, 'Repositories folder');
    if (input.commandCenterUrl !== undefined)
        updates.command_center_url = input.commandCenterUrl ? (0, session_1.requireBackend)(input.commandCenterUrl) : '';
    const file = location(options);
    await fs.mkdir(path.dirname(file), { recursive: true });
    let lock;
    try {
        lock = await fs.open(file + '.preferences.lock', 'wx', 0o600);
    }
    catch {
        throw new models_1.ToolingError('PROJECT_BUSY', 'Another settings update is in progress. Try again after it finishes.');
    }
    const temporary = file + '.' + (0, node_crypto_1.randomUUID)() + '.tmp';
    try {
        const config = await read(file);
        await fs.writeFile(temporary, JSON.stringify({ ...config, ...updates }, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
        await fs.rename(temporary, file);
        return readDesktopPreferences(options);
    }
    finally {
        await fs.rm(temporary, { force: true });
        await lock.close();
        await fs.unlink(file + '.preferences.lock');
    }
}
