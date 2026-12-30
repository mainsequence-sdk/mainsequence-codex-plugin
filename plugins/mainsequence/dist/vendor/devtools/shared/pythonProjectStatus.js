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
exports.PYTHON_SDK_PROJECT_URL = void 0;
exports.pythonExecutable = pythonExecutable;
exports.hasPythonProject = hasPythonProject;
exports.projectVersion = projectVersion;
exports.readPythonSdkStatus = readPythonSdkStatus;
const fs = __importStar(require("fs"));
const path = __importStar(require("path"));
exports.PYTHON_SDK_PROJECT_URL = 'https://raw.githubusercontent.com/mainsequence-sdk/mainsequence-sdk/main/pyproject.toml';
function pythonExecutable(root) {
    return process.platform === 'win32'
        ? path.join(root, '.venv', 'Scripts', 'python.exe')
        : path.join(root, '.venv', 'bin', 'python');
}
function hasPythonProject(root) {
    return fs.existsSync(path.join(root, 'pyproject.toml')) && !fs.existsSync(path.join(root, 'package.json'));
}
function projectVersion(content) {
    let inProject = false;
    for (const line of content.split(/\r?\n/)) {
        if (/^\s*\[/.test(line))
            inProject = /^\s*\[project\]\s*(?:#.*)?$/.test(line);
        if (!inProject)
            continue;
        const match = line.match(/^\s*version\s*=\s*["']([^"']+)["']\s*(?:#.*)?$/);
        if (match)
            return match[1];
    }
    throw new Error('The public SDK pyproject.toml has no project version.');
}
async function publicProject() {
    const response = await fetch(exports.PYTHON_SDK_PROJECT_URL, { headers: { Accept: 'text/plain' }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok)
        throw new Error('The public SDK version could not be read.');
    return response.text();
}
async function readPythonSdkStatus(root, capture, fetchProject = publicProject) {
    const latest = projectVersion(await fetchProject());
    // Import distribution metadata only: do not import the SDK or its auth bootstrap.
    const code = [
        'import importlib.metadata as metadata, json, sys',
        'from packaging.version import Version',
        'try:',
        "    local = metadata.version('mainsequence')",
        'except metadata.PackageNotFoundError:',
        '    local = None',
        'latest = sys.argv[1]',
        "status = 'not_installed' if local is None else ('update_available' if Version(local) < Version(latest) else ('ahead' if Version(local) > Version(latest) else 'current'))",
        "print(json.dumps(dict(latest=latest, installed=local, status=status, updateAvailable=status == 'update_available', updateSupported=False)))"
    ].join('\n');
    return { registryPublicationVerified: false, latestSourceVersion: latest, ...JSON.parse(await capture(pythonExecutable(root), ['-I', '-c', code, latest], root)) };
}
