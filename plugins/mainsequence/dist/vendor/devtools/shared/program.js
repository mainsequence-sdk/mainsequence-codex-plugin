"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isProgram = void 0;
exports.programInfo = programInfo;
exports.runProgramRole = runProgramRole;
exports.pluginRoot = pluginRoot;
/** MainSequence programs: a plugin's code and Node.js in one executable (a Node.js single executable
 * application), built for each platform and downloaded by the plugin where the machine has no
 * Node.js 22 or newer. The same code runs either way; this module covers what differs. */
const sharedTransport_1 = require("./sharedTransport.js");
Object.defineProperty(exports, "isProgram", { enumerable: true, get: function () { return sharedTransport_1.isProgram; } });
/** Written into each program by its build (program/build.cjs): which program and plugin version it is. */
function programInfo() {
    const info = globalThis.__MAINSEQUENCE_PROGRAM__;
    return info && typeof info.name === 'string' && typeof info.version === 'string' ? info : undefined;
}
/** What a program does besides its plugin's entry points: the per-user HTTP worker it starts as
 * itself, and the version check the launcher runs after a download. Call it first in a program's
 * entry; when it returns true the role ran and the entry points must not. */
function runProgramRole(argv = process.argv) {
    if (argv[2] === '--shared-http-worker' && argv[3]) {
        (0, sharedTransport_1.runSharedTransportWorker)(argv[3]);
        return true;
    }
    if (argv[2] === '--mainsequence-version') {
        process.stdout.write(`${programInfo()?.version ?? ''}\n`);
        return true;
    }
    return false;
}
/** The installed plugin's folder. A program does not live there, so the launcher names it in
 * MAINSEQUENCE_PLUGIN_ROOT; code run by Node.js from the plugin falls back to its own location. */
function pluginRoot(fallback) {
    return process.env.MAINSEQUENCE_PLUGIN_ROOT || fallback;
}
