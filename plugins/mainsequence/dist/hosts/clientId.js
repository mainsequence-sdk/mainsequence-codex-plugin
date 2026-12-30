"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CLIENT_ID = void 0;
/**
 * The client id of every sign-in the plugin starts, so MainSequence can tell that a person
 * connected Codex. Every devtools session and dispatcher of the plugin is built with it: on a
 * machine where another MainSequence tool is already signed in, the plugin asks for one sign-in
 * of its own, then uses the shared session like the other tools.
 */
exports.CLIENT_ID = 'mainsequence-codex-plugin';
