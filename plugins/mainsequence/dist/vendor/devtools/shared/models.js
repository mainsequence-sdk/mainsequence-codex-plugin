"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ToolingError = void 0;
class ToolingError extends Error {
    code;
    /** The backend's HTTP status, for a backend answer other than 401 and 403 (those have their own codes). */
    httpStatus;
    constructor(code, message, details = {}) {
        super(message);
        this.code = code;
        this.name = 'ToolingError';
        if (details.httpStatus !== undefined)
            this.httpStatus = details.httpStatus;
    }
}
exports.ToolingError = ToolingError;
