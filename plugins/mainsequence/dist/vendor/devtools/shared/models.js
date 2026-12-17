"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ToolingError = void 0;
class ToolingError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.code = code;
        this.name = 'ToolingError';
    }
}
exports.ToolingError = ToolingError;
