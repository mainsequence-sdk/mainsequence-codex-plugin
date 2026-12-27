"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CREDENTIAL_STORE_FAILURES = void 0;
exports.credentialStoreFailure = credentialStoreFailure;
/** Public credential-store diagnostics contain fixed text and reason codes only. */
exports.CREDENTIAL_STORE_FAILURES = {
    SESSION_UNAVAILABLE: 'The Linux desktop session bus is unavailable to this process. Start the host from your desktop session and forward DBUS_SESSION_BUS_ADDRESS and XDG_RUNTIME_DIR, plus DISPLAY or WAYLAND_DISPLAY when needed.',
    SERVICE_UNAVAILABLE: 'The desktop session is reachable, but Secret Service is unavailable. Start or install the desktop keyring service and retry.',
    LOCKED: 'The credential store is locked. Unlock the desktop keyring and retry.',
    ACCESS_DENIED: 'Access to the credential store was denied. Allow access in the desktop keyring and retry.',
    HELPER_UNAVAILABLE: 'The credential-store helper could not be started. Install secret-tool on Linux or check that the system credential-store helper is available.',
    HELPER_TIMEOUT: 'The credential store did not answer in time. It may be locked or waiting for a prompt. Check it and retry.',
    HELPER_FAILED: 'The credential-store helper failed. Check that the desktop session and keyring service are available, then retry.',
    INVALID_RECORD: 'The saved machine session record is invalid. Sign in again to replace it.',
    FOREIGN_ENTRY: 'The saved entry belongs to an older tool. Sign in to replace it.'
};
function credentialStoreFailure(reason) {
    if (typeof reason !== 'string' || !Object.prototype.hasOwnProperty.call(exports.CREDENTIAL_STORE_FAILURES, reason))
        return;
    return { reason: reason, message: exports.CREDENTIAL_STORE_FAILURES[reason] };
}
