"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.currentDirectory = currentDirectory;
const models_1 = require("./models.js");
/** Only consult the working directory for actions that actually need a project. */
function currentDirectory() {
    try {
        return process.cwd();
    }
    catch {
        throw new models_1.ToolingError('CURRENT_DIRECTORY_UNAVAILABLE', 'The working directory is no longer available. Change to an existing directory or reload the plugin host; for MCP actions, pass an explicit backend.');
    }
}
