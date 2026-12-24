"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.createOnboarding = createOnboarding;
const devtools_1 = require("../vendor/devtools/index.js");
const discovery_1 = require("./discovery.js");
const STEP_ACTIONS = new Set(['mark_done', 'turn_off', 'turn_on', 'redo']);
const STEP_KEY = /^[a-z][a-z0-9_]{0,63}$/;
/**
 * The platform's onboarding checklist in Codex: the same list Command Center's Tutorial shows,
 * read and changed through devtools as the context's verified account. It belongs to the
 * person, not to an environment, so it needs only the contextId from mainsequence_open.
 *
 * The model reads it (mainsequence_onboarding). Marking, turning off, turning on and redoing a
 * step, and opening Command Center, are the person's own presses in the panel
 * (mainsequence_onboarding_step, app-only).
 */
function createOnboarding(discovery, dependencies = {}) {
    const preferences = dependencies.preferences ?? devtools_1.readDesktopPreferences;
    function answer(result) {
        // A sign-in failure ends the panel's view; any other failure is reported with the checklist the devtools answer carries, if any.
        if (result.error && ['AUTH_REJECTED', 'NOT_AUTHENTICATED'].includes(result.error.code))
            throw new discovery_1.DiscoveryError(result.error.code, result.summary);
        return { summary: result.summary, checklist: result.data ?? null, ...(result.status === 'success' ? {} : { error: result.error ?? { code: 'API_ERROR', message: result.summary } }) };
    }
    async function call(name, args, dispatch) {
        return discovery.scoped(dispatch, args, async (context) => {
            const scope = { backend: context.backend, expectedAccount: context.account };
            if (name === 'mainsequence_onboarding')
                return answer(await dispatch({ action: 'onboarding', ...scope }));
            const action = String(args.action);
            if (action === 'open_command_center') {
                const { checklist: opened, ...rest } = answer(await dispatch({ action: 'onboarding-link', commandCenterUrl: (await preferences()).commandCenterUrl }));
                return { ...rest, url: opened?.url ?? null };
            }
            if (!STEP_ACTIONS.has(action))
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', `action must be one of ${[...STEP_ACTIONS].join(', ')} or open_command_center.`);
            if (typeof args.stepKey !== 'string' || !STEP_KEY.test(args.stepKey))
                throw new discovery_1.DiscoveryError('INVALID_REQUEST', 'stepKey must be the key of a step from mainsequence_onboarding.');
            return answer(await dispatch({ action: 'onboarding-step', ...scope, stepKey: args.stepKey, stepAction: action }));
        }, { environment: false });
    }
    return { call };
}
