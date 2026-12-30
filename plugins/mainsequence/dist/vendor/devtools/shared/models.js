"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ToolingError = void 0;
const credentialStoreFailure_1 = require("./credentialStoreFailure.js");
class ToolingError extends Error {
    code;
    /** The backend's HTTP status, for a backend answer other than 401 and 403 (those have their own codes). */
    httpStatus;
    /** Why the credential store failed, when that is known. Never the store program's own output. */
    reason;
    constructor(code, message, details = {}) {
        super(message);
        this.code = code;
        this.name = 'ToolingError';
        if (details.httpStatus !== undefined)
            this.httpStatus = details.httpStatus;
        const reason = (0, credentialStoreFailure_1.credentialStoreFailure)(details.reason)?.reason;
        if (reason)
            this.reason = reason;
    }
}
exports.ToolingError = ToolingError;
