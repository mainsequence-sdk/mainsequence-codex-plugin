import { readDesktopPreferences, type ActionResult, type OnboardingStepAction } from '@dev-mainsequence/devtools';
import { DiscoveryError, type Dispatch, type createDiscovery } from './discovery';

type Row = Record<string, unknown>;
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
export function createOnboarding(discovery: ReturnType<typeof createDiscovery>, dependencies: { preferences?: () => Promise<{ commandCenterUrl: string }> } = {}) {
  const preferences = dependencies.preferences ?? readDesktopPreferences;
  function answer(result: ActionResult) {
    // A sign-in failure ends the panel's view; any other failure is reported with the checklist the devtools answer carries, if any.
    if (result.error && ['AUTH_REJECTED', 'NOT_AUTHENTICATED'].includes(result.error.code)) throw new DiscoveryError(result.error.code, result.summary);
    return { summary: result.summary, checklist: result.data ?? null, ...(result.status === 'success' ? {} : { error: result.error ?? { code: 'API_ERROR', message: result.summary } }) };
  }
  async function call(name: string, args: Row, dispatch: Dispatch) {
    return discovery.scoped(dispatch, args, async context => {
      const scope = { backend: context.backend, expectedAccount: context.account };
      if (name === 'mainsequence_onboarding') return answer(await dispatch({ action: 'onboarding', ...scope }));
      const action = String(args.action);
      if (action === 'open_command_center') {
        const { checklist: opened, ...rest } = answer(await dispatch({ action: 'onboarding-link', commandCenterUrl: (await preferences()).commandCenterUrl }));
        return { ...rest, url: (opened as { url?: string } | null)?.url ?? null };
      }
      if (!STEP_ACTIONS.has(action)) throw new DiscoveryError('INVALID_REQUEST', `action must be one of ${[...STEP_ACTIONS].join(', ')} or open_command_center.`);
      if (typeof args.stepKey !== 'string' || !STEP_KEY.test(args.stepKey)) throw new DiscoveryError('INVALID_REQUEST', 'stepKey must be the key of a step from mainsequence_onboarding.');
      return answer(await dispatch({ action: 'onboarding-step', ...scope, stepKey: args.stepKey, stepAction: action as OnboardingStepAction }));
    }, { environment: false });
  }
  return { call };
}
