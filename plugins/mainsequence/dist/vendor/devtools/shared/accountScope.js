"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.validateExpectedAccount = validateExpectedAccount;
exports.bindSessionAccount = bindSessionAccount;
const models_1 = require("./models.js");
function validateExpectedAccount(value) {
    if (typeof value !== 'string' || !value.trim() || value.length > 300 || /[\r\n\0]/.test(value)) {
        throw new models_1.ToolingError('INVALID_REQUEST', 'Use the account returned by verified session status.');
    }
}
/** Opt-in account scope for domain operations; never silently weaken a custom transport. */
async function bindSessionAccount(session, backend, expectedAccount) {
    if (expectedAccount === undefined)
        return session;
    validateExpectedAccount(expectedAccount);
    if (!session.withAccount)
        throw new models_1.ToolingError('UNSUPPORTED_ACTION', 'This session transport does not support account-bound operations. Upgrade its session implementation.');
    return session.withAccount(backend, expectedAccount);
}
